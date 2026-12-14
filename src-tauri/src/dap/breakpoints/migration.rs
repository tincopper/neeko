//! 断点 file key 的路径迁移规则：文件 / 目录改名后，断点跟着搬到新地址。
//!
//! ## 为什么是**纯函数**
//!
//! 「哪些断点属于这次改名」是路径身份规则，不是编排。规则写在这里，仓储
//! （[`super::store`]）与编排（[`super::service`]）都只查询它，不各自实现一遍
//! 前缀匹配 —— 复制一份就迟早出现「tab 搬了、断点没搬」或 `/src/a` 误命中
//! `/src/abc` 这类段边界错误。
//!
//! ## 字母表
//!
//! 断点 key 是前端 `absFilePath`（`shared/utils/fileRef.ts` 的 `canonicalFsPath`）：
//! **`/` 归一、无尾斜杠**的绝对路径。本模块的输入输出都用同一字母表，因此比较前
//! 一律先 [`normalize`]（调用方给的 key 可能来自旧数据或 Windows 形态）。

/// 一次文件系统 Rename 在断点域里的投影。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BreakpointPathMigration {
    /// 源绝对路径（`/` 归一形态）。
    pub old_path: String,
    /// 目标绝对路径（`/` 归一形态）。
    pub new_path: String,
    /// 源是目录：命中其下全部后代（按路径段边界）；否则只命中精确路径。
    pub recursive: bool,
}

/// 一个被迁移的断点文件（`old → new` 及其搬运的行数）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MigratedBreakpointFile {
    /// 迁移前的 file key。
    pub old_path: String,
    /// 迁移后的 file key。
    pub new_path: String,
    /// 从源文件搬到新 key 的行数（目标原有行不计）。
    pub lines: usize,
}

/// 路径归一：分隔符统一为 `/`，去掉尾随 `/`（根 `/` 保留）。
#[must_use]
fn normalize(path: &str) -> String {
    let unified = path.replace('\\', "/");
    let trimmed = unified.trim_end_matches('/');
    if trimmed.is_empty() && unified.starts_with('/') {
        return "/".to_string();
    }
    trimmed.to_string()
}

/// 工作区根 + 相对路径 → 断点 key 形态的绝对路径。
///
/// 断点 key 的字母表由本域铸造（与前端 `canonicalFsPath` 同形），所以拼根只在这里
/// 发生一次：调用方给的是宿主形态的根（Windows 可能是 `C:\…`）与 `/` 分隔的相对
/// 路径，输出统一为 `/` 归一形态。
#[must_use]
pub fn breakpoint_key(root: &str, relative: &str) -> String {
    let root = normalize(root);
    let relative = normalize(relative).trim_start_matches('/').to_string();
    if relative.is_empty() {
        return root;
    }
    // 根为 `/` 时不再补分隔符（`//a.ts` 不是合法 key）。
    if root.is_empty() {
        return relative;
    }
    if root == "/" {
        return format!("/{relative}");
    }
    format!("{root}/{relative}")
}

/// 断点 key 迁移后的新地址；不受本次改名影响返回 `None`。
///
/// 规则：
/// - **精确命中**源路径（文件改名）→ 目标路径；
/// - `recursive`（目录改名）时按**路径段边界**命中后代，保留相对后缀 ——
///   `/src/a` 不得命中 `/src/abc/x.ts`（裸 `starts_with` 的经典错误）；
/// - 其余一律 `None`（虚拟 FileRef / 其他目录的文件不参与）。
#[must_use]
pub fn rewrite_breakpoint_path(plan: &BreakpointPathMigration, file_path: &str) -> Option<String> {
    let old_path = normalize(&plan.old_path);
    let new_path = normalize(&plan.new_path);
    // 空路径只会造出伪身份（拼出 `/` 或纯后缀），一律不参与。
    if old_path.is_empty() || new_path.is_empty() {
        return None;
    }
    let file_path = normalize(file_path);
    if file_path == old_path {
        return Some(new_path);
    }
    if !plan.recursive {
        return None;
    }
    // 段边界：前缀后必须紧跟 `/`，否则 `/src/a` 会误命中 `/src/abc/x.ts`。
    let prefix = format!("{old_path}/");
    let suffix = file_path.strip_prefix(&prefix)?;
    Some(if new_path == "/" {
        format!("/{suffix}")
    } else {
        format!("{new_path}/{suffix}")
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn plan(old: &str, new: &str, recursive: bool) -> BreakpointPathMigration {
        BreakpointPathMigration {
            old_path: old.to_string(),
            new_path: new.to_string(),
            recursive,
        }
    }

    /// 文件改名只命中精确源路径：同目录的其他文件、名字相近的文件都不动。
    #[test]
    fn exact_file_rename_only_touches_the_source_path() {
        let p = plan("/src/a.ts", "/src/b.ts", false);

        assert_eq!(
            rewrite_breakpoint_path(&p, "/src/a.ts").as_deref(),
            Some("/src/b.ts")
        );
        assert_eq!(rewrite_breakpoint_path(&p, "/src/a.tsx"), None);
        assert_eq!(rewrite_breakpoint_path(&p, "/src/other.ts"), None);
        // 文件改名不递归：即使存在同名前缀的后代也不动（文件不可能有后代）。
        assert_eq!(rewrite_breakpoint_path(&p, "/src/a.ts/x.ts"), None);
    }

    /// 目录改名：后代保留相对后缀。
    #[test]
    fn directory_rename_keeps_relative_suffix() {
        let p = plan("/src/pkg", "/src/pkg2", true);

        assert_eq!(
            rewrite_breakpoint_path(&p, "/src/pkg/main.ts").as_deref(),
            Some("/src/pkg2/main.ts")
        );
        assert_eq!(
            rewrite_breakpoint_path(&p, "/src/pkg/deep/inner.ts").as_deref(),
            Some("/src/pkg2/deep/inner.ts")
        );
        // 目录自身不是断点 key（断点只挂文件），但精确命中同样成立。
        assert_eq!(
            rewrite_breakpoint_path(&p, "/src/pkg").as_deref(),
            Some("/src/pkg2")
        );
    }

    /// **段边界**：`/src/a` 不得命中 `/src/abc/...`。
    /// 变异验证：把 `format!("{old}/")` 换成裸 `starts_with(&old)` ⇒ 本用例红。
    #[test]
    fn adjacent_prefix_is_not_matched() {
        let p = plan("/src/a", "/src/b", true);

        assert_eq!(rewrite_breakpoint_path(&p, "/src/abc/x.ts"), None);
        assert_eq!(rewrite_breakpoint_path(&p, "/src/ab"), None);
        assert_eq!(
            rewrite_breakpoint_path(&p, "/src/a/x.ts").as_deref(),
            Some("/src/b/x.ts")
        );
    }

    /// 无关路径返回 `None`（含其他目录、父目录）。
    #[test]
    fn unrelated_paths_are_untouched() {
        let p = plan("/proj/src", "/proj/lib", true);

        assert_eq!(rewrite_breakpoint_path(&p, "/proj/other/x.ts"), None);
        assert_eq!(rewrite_breakpoint_path(&p, "/proj/x.ts"), None);
        assert_eq!(rewrite_breakpoint_path(&p, "/elsewhere/src/x.ts"), None);
    }

    /// 分隔符与尾斜杠不影响命中（Windows 形态 / 前端 `canonicalFsPath` 之外的来源）。
    #[test]
    fn separator_and_trailing_slash_variants_converge() {
        let p = plan("/src/a", "/src/b", true);

        assert_eq!(
            rewrite_breakpoint_path(&p, "\\src\\a\\x.ts").as_deref(),
            Some("/src/b/x.ts")
        );
        assert_eq!(
            rewrite_breakpoint_path(&p, "/src/a/x.ts/").as_deref(),
            Some("/src/b/x.ts")
        );
    }

    /// 根为空（无项目根）时不产生伪路径。
    #[test]
    fn empty_root_or_path_never_matches() {
        let p = plan("", "/src/b", true);
        assert_eq!(rewrite_breakpoint_path(&p, "/src/a/x.ts"), None);

        let p = plan("/src/a", "", true);
        assert_eq!(rewrite_breakpoint_path(&p, "/src/a/x.ts"), None);
    }

    /// 拼根：`/` 归一、不产生双斜杠；相对路径可带前导 `/`。
    #[test]
    fn breakpoint_key_joins_root_and_relative_path() {
        assert_eq!(breakpoint_key("/proj", "src/a.ts"), "/proj/src/a.ts");
        assert_eq!(breakpoint_key("/proj/", "/src/a.ts"), "/proj/src/a.ts");
        assert_eq!(breakpoint_key("/", "a.ts"), "/a.ts");
        assert_eq!(breakpoint_key("/proj", ""), "/proj");
    }
}
