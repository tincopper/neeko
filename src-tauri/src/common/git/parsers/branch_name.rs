//! 当前分支名的**唯一归一出口**。
//!
//! # 为什么必须只有一个出口
//!
//! 同一个事实（detached HEAD）在改造前的代码里有三种字符串：
//!
//! | 位置 | detached 时 |
//! |---|---|
//! | `operations/info.rs` | `"HEAD (detached)"` |
//! | `operations/files.rs` | `"HEAD"` |
//! | `operations/sync.rs` ×3 | 原样透传 |
//!
//! 只有 `files.rs` 那份进了 status 快照，所以现状能工作 —— 但它依赖「某个调用点恰好
//! 用了哪种归一」这种偶然。前端的 `useGitStatusEventsSync` 拿 `snap.branch !== prevBranch`
//! 判「分支变了要刷新分支清单」，两个不同的归一值会让这条判定永远为真（或永远为假）。
//!
//! # 归一规则
//!
//! - `(detached)` → `"HEAD"`（`files.rs` 那份，也是进快照的那份 —— 前端契约）
//! - 空 → `"HEAD"`（git 无输出时的既有兜底）
//! - 其余 → 原样
//!
//! **不 trim 前后空格以外的处理**：分支名可以合法地含空格（`git branch 'a b'`），
//! 只去掉 git 输出自带的换行 / 首尾空白。

/// 把 `# branch.head <raw>` 或 `rev-parse --abbrev-ref HEAD` 的原始输出归一成对外值。
#[must_use]
pub fn normalize_current_branch(raw: &str) -> String {
    let trimmed = raw.trim();
    // v2 的 detached 标记是字面量 `(detached)`；v1 的 `rev-parse` 在 detached 时给 `HEAD`。
    if trimmed.is_empty() || trimmed == "(detached)" {
        return "HEAD".to_string();
    }
    trimmed.to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detached_marker_becomes_head() {
        assert_eq!(normalize_current_branch("(detached)"), "HEAD");
    }

    #[test]
    fn plain_branch_passes_through() {
        assert_eq!(normalize_current_branch("main"), "main");
        assert_eq!(normalize_current_branch("feature/a b"), "feature/a b");
    }

    #[test]
    fn empty_becomes_head() {
        assert_eq!(normalize_current_branch(""), "HEAD");
        assert_eq!(normalize_current_branch("   "), "HEAD");
    }

    #[test]
    fn trailing_newline_from_git_output_is_trimmed() {
        assert_eq!(normalize_current_branch("main\n"), "main");
    }
}
