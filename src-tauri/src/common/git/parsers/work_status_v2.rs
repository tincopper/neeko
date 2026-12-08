//! `git status --porcelain=v2 -z --branch` 的唯一解析入口。
//!
//! # 为什么是 v2
//!
//! v2 用**一条命令**同时给出工作区状态（entries）、当前分支、领先/落后上游 —— 三者
//! 来自同一次读取，因此**内部一致**。v1 的三条命令（`status` / `rev-parse` / `rev-list`）
//! 跨越三个时刻，中间任何 commit / checkout / fetch 都会让快照自相矛盾。
//!
//! v2 相对 v1 还有两个硬优势：
//!
//! - `# branch.*` 是**机器可读**字段；v1 的 `## main...origin/main [ahead 1]` 是给人看的
//!   一行文本，detached / unborn 形态不稳定。
//! - `-z` 下路径**不做 C 转义**，且恒为记录的**最后一个**字段（NUL 结尾）—— 含空格 /
//!   制表符 / 非 ASCII 的路径无需解码、也不会被截断（实测：`sp ace.txt`、`tab\there.txt`）。
//!
//! # 记录格式（`-z` 形态）
//!
//! | 前缀 | 含义 | 字段布局 |
//! |---|---|---|
//! | `# ` | 注释（分支信息） | `# branch.head <name>` / `# branch.ab +<ahead> -<behind>` |
//! | `1 ` | 普通变更 | `1 XY sub mH mI mW hH hI <path>` |
//! | `2 ` | rename / copy | `2 XY sub mH mI mW hH hI X<score> <new>`，**下一条记录是 `<old>`** |
//! | `u ` | unmerged | `u XY sub m1 m2 m3 mW h1 h2 h3 <path>` |
//! | `? ` | 未跟踪 | `? <path>` |
//!
//! **rename 的顺序与 v1 相反**：v1 行是 `old -> new`，v2 `-z` 是 `new` 后紧跟 `old`
//! （两次 `split('\0')` 各得一段）。这是本解析器最容易写错的一处。
//!
//! `# branch.ab` **无 upstream 时整行缺失** —— 恰好对应调用方要求的 `(0, 0)` 语义，
//! 不是错误。

use crate::common::git::parsers::branch_name::normalize_current_branch;
use crate::common::git::parsers::entry::{build_entry, EntryParts};
use crate::common::types::FileChange;

/// 一次读取得到的完整工作区状态（`WorkStatus` 的唯一构造来源）。
#[derive(Debug, Clone, PartialEq)]
pub struct WorkStatus {
    /// 变更条目（顺序与 git 输出一致）。
    pub entries: Vec<FileChange>,
    /// 当前分支，已归一（detached ⇒ `"HEAD"`，unborn ⇒ 分支名）。
    pub branch: String,
    /// 相对 `@{upstream}` 领先的提交数；无 upstream ⇒ 0。
    pub ahead: u32,
    /// 相对 `@{upstream}` 落后的提交数；无 upstream ⇒ 0。
    pub behind: u32,
}

/// 解析 `git status --porcelain=v2 -z --branch` 的输出。
///
/// 返回 `None` 仅当输出为空（非仓库时 git 以 exit 128 退出且 stdout 为空 ——
/// 该判定由调用方按 exit code 做，见 `git-domain.md` §11「行为分支走确定性 exit code」）。
///
/// **不 trim**：路径可以合法地含首尾空格，只丢弃末尾 NUL 切出的空片段
/// （`git-domain.md` §8 对 `-z` 的既有约定）。
#[must_use]
pub fn parse_work_status_v2(output: &[u8]) -> Option<WorkStatus> {
    if output.is_empty() {
        return None;
    }
    let text = String::from_utf8_lossy(output);

    let mut entries: Vec<FileChange> = Vec::new();
    let mut branch: Option<String> = None;
    let mut ahead = 0u32;
    let mut behind = 0u32;

    let mut fields = text.split('\0');
    while let Some(record) = fields.next() {
        if record.is_empty() {
            continue;
        }

        // 注释行：分支信息（唯一来源是 v2 的 `# branch.*`）
        if let Some(rest) = record.strip_prefix("# ") {
            if let Some(head) = rest.strip_prefix("branch.head ") {
                branch = Some(normalize_current_branch(head));
            } else if let Some(ab) = rest.strip_prefix("branch.ab ") {
                (ahead, behind) = parse_branch_ab(ab);
            }
            continue;
        }

        let Some((kind, rest)) = record.split_once(' ') else {
            continue;
        };
        match kind {
            // `1 XY sub mH mI mW hH hI <path>` —— path 是第 8 个空格分隔字段之后
            "1" => {
                if let Some((x, y, path)) = split_xy_and_path(rest, 6) {
                    push_entry(&mut entries, path.to_string(), x, y, None);
                }
            }
            // `2 XY sub mH mI mW hH hI X<score> <new>`，下一条记录是 `<old>`
            "2" => {
                let old = fields.next().unwrap_or_default();
                if let Some((x, y, path)) = split_xy_and_path(rest, 7) {
                    let renamed_from = if old.is_empty() {
                        None
                    } else {
                        Some(old.to_string())
                    };
                    push_entry(&mut entries, path.to_string(), x, y, renamed_from);
                }
            }
            // `u XY sub m1 m2 m3 mW h1 h2 h3 <path>` —— path 在第 8 个字段之后
            "u" => {
                if let Some((x, y, path)) = split_xy_and_path(rest, 8) {
                    push_entry(&mut entries, path.to_string(), x, y, None);
                }
            }
            // `? <path>`
            "?" => push_entry(&mut entries, rest.to_string(), b'?', b'?', None),
            _ => {}
        }
    }

    Some(WorkStatus {
        entries,
        // 缺 `# branch.head` 只可能出现在畸形输入里；空串是既有语义（`files.rs` 的兜底）。
        branch: branch.unwrap_or_default(),
        ahead,
        behind,
    })
}

/// 从 `XY sub <n 个哈希字段> <path>` 的剩余部分切出 `(x, y, path)`。
///
/// `skip` = XY 与 path 之间的**空格分隔字段数**（不含 XY 本身）：记录类型 1 是 6 个
/// （sub / mH / mI / mW / hH / hI），类型 2 是 7 个（多一个 `X<score>`），
/// 类型 u 是 8 个（sub / m1 / m2 / m3 / mW / h1 / h2 / h3）。
///
/// 用**字段计数**而不是 `split_whitespace` 再拼回：哈希字段恒无空格，而 path 可以有 ——
/// 按字段数跳过前缀后，剩余整体就是 path（含其中的空格）。
fn split_xy_and_path(rest: &str, skip: usize) -> Option<(u8, u8, &str)> {
    let xy = rest.get(..2)?;
    // v2 用 `.` 表示「该侧未修改」，v1 用空格。对外一律是 v1 形态（空格）：
    // 前端 `gitStatusGroups` / `conflictEntry` 按空格判「该侧无变更」。
    let x = normalize_xy_byte(*xy.as_bytes().first()?);
    let y = normalize_xy_byte(*xy.as_bytes().get(1)?);
    if rest.as_bytes().get(2) != Some(&b' ') {
        return None;
    }

    let mut remainder = rest.get(3..)?;
    for _ in 0..skip {
        let idx = remainder.find(' ')?;
        remainder = remainder.get(idx + 1..)?;
    }
    if remainder.is_empty() {
        return None;
    }
    Some((x, y, remainder))
}

/// v2 的 `'.'`（未修改）→ v1 的 `' '`；其余字符原样。
const fn normalize_xy_byte(byte: u8) -> u8 {
    if byte == b'.' {
        b' '
    } else {
        byte
    }
}

/// 解析 `# branch.ab` 的 `+<ahead> -<behind>`。
///
/// 缺失该行（无 upstream）时调用方保持 `(0, 0)` —— 那是合法状态，不是错误。
fn parse_branch_ab(raw: &str) -> (u32, u32) {
    let mut ahead = 0u32;
    let mut behind = 0u32;
    for token in raw.split_whitespace() {
        if let Some(n) = token.strip_prefix('+') {
            ahead = n.parse().unwrap_or(0);
        } else if let Some(n) = token.strip_prefix('-') {
            behind = n.parse().unwrap_or(0);
        }
    }
    (ahead, behind)
}

fn push_entry(
    entries: &mut Vec<FileChange>,
    raw_path: String,
    x: u8,
    y: u8,
    renamed_from: Option<String>,
) {
    if let Some(entry) = build_entry(EntryParts {
        raw_path,
        x,
        y,
        renamed_from,
    }) {
        entries.push(entry);
    }
}

#[cfg(test)]
mod tests;
