//! Shared types for file changes, git branches, commits, PRs, and worktrees.
//!
//! 按域分组：文件变更 / 文件树在 [`file`]，git 分支 / 提交 / worktree 在 [`git`]，
//! PR 与 PR 评论在 [`pr`]。本文件只做 `mod` 声明与 re-export（红线 9）。

mod file;
mod git;
mod pr;

#[cfg(test)]
mod tests;

pub use file::*;
pub use git::*;
pub use pr::*;
