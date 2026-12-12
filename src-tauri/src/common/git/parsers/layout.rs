//! `RepoLayout` —— 仓库**静态结构**的一次往返取数与其唯一解析入口。
//!
//! # 为什么与 `WorkStatus` 分开
//!
//! 「工作区有哪些变更」是高频、必须内部一致的（→ `work_status_v2`，一条命令）；
//! 「仓库有哪些分支 / worktree / 远端」是低频、彼此独立的结构信息。两类数据的
//! **一致性要求不同**：前者不能跨时刻拼接，后者可以合并成一次往返而不要求与 status 同步。
//!
//! 合并它们会让 layout 跟着高频的 status 一起重算，且脚本变长、失败归因变模糊。
//!
//! # 线上格式（仅 WSL / SSH）
//!
//! 三条命令的输出用 U+001E（ASCII Record Separator）分隔：
//!
//! ```text
//! <for-each-ref 输出><U+001E><worktree list --porcelain 输出><U+001E><remote url>
//! ```
//!
//! **为什么不用换行分隔**：分支名可以合法地含空格（`git branch 'a b'`），路径可以含换行。
//! U+001E 是 ASCII 控制字符，而 git 的 refname 规则（`git-check-ref-format`）**禁止**控制
//! 字符 —— 它不可能出现在前两块的键值里。这与 `git-domain.md` §8「能用 `-z` 就用 `-z`，
//! 不要在调用点撒转义」是同一个原则：**用不可能出现在数据里的分隔符**。
//!
//! 脚本侧**必须**用 POSIX 八进制 `printf '\036'`，不能写 `printf '\x1e'`：`\xHH` 是 bash
//! 扩展，dash（Ubuntu 的 `/bin/sh`）会原样输出 4 个字符，脚本于是「成功」却不含分隔符
//! （v1.0.15 的 CI 红）。方言契约见 `GitTransport::run_git_script`。
//!
//! Local 不走脚本：Windows 的 `cmd /C` 跑不了 POSIX 脚本（`run_git_script` 直接拒绝），
//! Local 侧走 git2 取数（零进程，比任何脚本都快），两条路径的**解析与去重规则共用本模块**。

use crate::common::git::parsers::branch_name::normalize_current_branch;
use crate::common::types::{GitBranchRef, GitProvider, Worktree};

/// 块分隔符（ASCII RS）。见模块文档「为什么不用换行分隔」。
pub const BLOCK_SEPARATOR: char = '\u{1e}';

/// 仓库静态结构（`RepoLayout` 的唯一构造来源）。
#[derive(Debug, Clone)]
pub struct RepoLayout {
    /// 当前分支，已归一（detached ⇒ `"HEAD"`）。
    pub current_branch: String,
    /// 本地 + 远程跟踪分支的来源保留清单（规则见 [`merge_branch_refs`]）。
    pub branches: Vec<GitBranchRef>,
    /// linked worktree 清单（**已剔除主工作树**）。
    pub worktrees: Vec<Worktree>,
    /// 远端 url 检测出的平台。
    pub provider: GitProvider,
}

/// 解析脚本形态的三块输出（WSL / SSH）。
///
/// `target` 决定路径归一语义（Local 锚定 canonical 形态，远端只能词法归一）；
/// 本函数只用于 WSL / SSH（Local 走 git2），故不会触发阻塞 fs。
///
/// 返回 `None` = **协议不匹配**（输出里没有块分隔符）。没有可回落的旧路径：调用方必须
/// 判错，并在错误里带上「期望哪种分隔符 / 实际拿到了什么」—— 只说 unexpected output
/// 的报错会让人再去手工复现一遍 shell（见 `git-domain.md` §17）。
#[must_use]
pub fn parse_repo_layout_script(
    output: &str,
    target: &crate::common::executor::factory::ExecTarget,
) -> Option<RepoLayout> {
    let mut blocks = output.split(BLOCK_SEPARATOR);
    let refs_block = blocks.next()?;
    let worktree_block = blocks.next()?;
    // 第三块是 remote url；缺失（没有 origin）⇒ 空串 ⇒ Unknown
    let remote_url = blocks.next().unwrap_or_default();

    let (current_branch, branches) = parse_for_each_ref(refs_block);
    Some(RepoLayout {
        current_branch,
        branches,
        worktrees: normalize_worktrees(target, parse_worktree_porcelain(worktree_block)),
        provider: crate::common::git::provider::detect_provider(remote_url.trim()),
    })
}

/// 解析 `git for-each-ref --format='%(HEAD)|%(refname)' refs/heads refs/remotes`。
///
/// 一条命令同时给出三样东西（原先要 `rev-parse` + `branch` + `branch -r` 三条）：
///
/// - `*|refs/heads/x` ⇒ 当前分支是 `x`；
/// - `refs/heads/*` ⇒ 本地分支；
/// - `refs/remotes/*` ⇒ 远程跟踪分支。
#[must_use]
pub fn parse_for_each_ref(block: &str) -> (String, Vec<GitBranchRef>) {
    let mut current = String::new();
    let mut local: Vec<String> = Vec::new();
    let mut remote: Vec<String> = Vec::new();

    for line in block.lines() {
        let Some((head, refname)) = line.split_once('|') else {
            continue;
        };
        let refname = refname.trim();
        if let Some(name) = refname.strip_prefix("refs/heads/") {
            if head.trim() == "*" {
                current = name.to_string();
            }
            local.push(name.to_string());
        } else if let Some(name) = refname.strip_prefix("refs/remotes/") {
            remote.push(name.to_string());
        }
    }

    let branches = merge_branch_refs(&local, &remote);
    let current_branch = normalize_current_branch(&current);
    (current_branch, branches)
}

/// Build the source-preserving branch ref list shared by git2 and shell discovery.
///
/// The backend keeps both local and remote refs even when their short names match. UI
/// projections may hide duplicate choices, but the read contract must not discard facts.
#[must_use]
pub fn merge_branch_refs(local: &[String], remote: &[String]) -> Vec<GitBranchRef> {
    let mut branches = local
        .iter()
        .filter(|name| !name.is_empty())
        .cloned()
        .map(|name| GitBranchRef::Local { name })
        .collect::<Vec<_>>();

    for name in remote {
        let name = name.trim();
        let Some((remote_name, branch_name)) = name.split_once('/') else {
            continue;
        };
        if remote_name.is_empty() || branch_name.is_empty() || branch_name == "HEAD" {
            continue;
        }
        branches.push(GitBranchRef::Remote {
            remote: remote_name.to_string(),
            name: branch_name.to_string(),
        });
    }

    branches
}

/// 解析出的**原始** worktree 条目（路径尚未归一）。
//
/// 为什么不让 [`parse_worktree_porcelain`] 直接产出 [`Worktree`]：`path` 字段是**身份渲染**
/// （红线 12：前端据此拼 `WorkspaceKey`，必须与 `WorkspaceRef::key()` 逐字同形），
/// 归一需要 `ExecTarget` 语义（Local 锚定到文件系统 canonical 形态，远端只能词法归一），
/// 而 Local 的 `canonicalize` 是**阻塞 fs**（红线 3：必须在 `spawn_blocking` 内）。
/// 纯函数解析器不能做这些，故两段分家：本结构 → [`normalize_worktrees`]。
pub struct RawWorktree {
    /// git 输出的原始路径（未归一、未去重）。
    pub raw_path: String,
    /// 分支名（已剥 `refs/heads/`）；detached 时是归一值 `"HEAD"`。
    pub branch: String,
    /// HEAD commit hash。
    pub head: String,
}

/// 把原始条目归成对外的 [`Worktree`]（**身份渲染的唯一出口**）。
///
/// 归一失败的条目**不进清单**：宁可缺一项，也不对外产出第二种身份表示
/// （`common/git/checkout_path.rs` 的既有契约）。
///
/// 调用方必须保证自己在阻塞池内（Local 的 `canonicalize` 是阻塞 fs，红线 3）。
#[must_use]
pub fn normalize_worktrees(
    target: &crate::common::executor::factory::ExecTarget,
    raw: Vec<RawWorktree>,
) -> Vec<Worktree> {
    raw.into_iter()
        .filter_map(|item| {
            match crate::common::git::checkout_path::CheckoutPath::resolve(target, &item.raw_path) {
                Ok(path) => Some(Worktree {
                    path: path.identity().to_string(),
                    branch: item.branch,
                    head: item.head,
                }),
                Err(e) => {
                    log::warn!(
                        "[git] dropping worktree `{}`: path is not normalizable: {e}",
                        item.raw_path
                    );
                    None
                }
            }
        })
        .collect()
}

/// 解析 `git worktree list --porcelain`（**已剔除主工作树**，路径未归一）。
///
/// porcelain 输出形如：
///
/// ```text
/// worktree /path/to/main
/// HEAD <sha>
/// branch refs/heads/main
///
/// worktree /path/to/linked
/// HEAD <sha>
/// detached
/// ```
///
/// 主工作树恒为**首项**（git-worktree(1) 契约），两个调用方（git info / 会话单元归属）
/// 要的都是 linked 部分，故此处剔除。
///
/// **branch 剥 `refs/heads/` 前缀**：前端 `filterWorktreeBranches` 用 `wt.branch` 做集合
/// 排除（「已被某个 worktree 占用的分支不能切」），带前缀就永远排除不掉。
#[must_use]
pub fn parse_worktree_porcelain(block: &str) -> Vec<RawWorktree> {
    let mut result: Vec<RawWorktree> = Vec::new();
    let mut path: Option<String> = None;
    let mut head = String::new();
    let mut branch = String::new();
    let mut detached = false;

    fn flush(
        path: &mut Option<String>,
        head: &mut String,
        branch: &mut String,
        detached: &mut bool,
        result: &mut Vec<RawWorktree>,
    ) {
        if let Some(raw_path) = path.take() {
            result.push(RawWorktree {
                raw_path,
                branch: if *detached || branch.is_empty() {
                    normalize_current_branch("(detached)")
                } else {
                    branch.clone()
                },
                head: head.clone(),
            });
        }
        head.clear();
        branch.clear();
        *detached = false;
    }

    for line in block.lines() {
        if line.trim().is_empty() {
            flush(
                &mut path,
                &mut head,
                &mut branch,
                &mut detached,
                &mut result,
            );
            continue;
        }
        if let Some(rest) = line.strip_prefix("worktree ") {
            // 新条目开始前若上一条没遇到空行（git 的稳定行为是分隔，但别依赖它）
            flush(
                &mut path,
                &mut head,
                &mut branch,
                &mut detached,
                &mut result,
            );
            path = Some(rest.trim().to_string());
        } else if let Some(rest) = line.strip_prefix("HEAD ") {
            head = rest.trim().to_string();
        } else if let Some(rest) = line.strip_prefix("branch ") {
            branch = rest
                .trim()
                .strip_prefix("refs/heads/")
                .unwrap_or(rest.trim())
                .to_string();
        } else if line.trim() == "detached" {
            detached = true;
        }
    }
    flush(
        &mut path,
        &mut head,
        &mut branch,
        &mut detached,
        &mut result,
    );

    // 主工作树恒为首项 ⇒ 剔除
    if !result.is_empty() {
        result.remove(0);
    }
    result
}

#[cfg(test)]
mod tests;
