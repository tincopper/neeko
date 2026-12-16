//! High-level git operations (push, pull, clone, etc.) using the transport abstraction.
//!
//! 按 services.rs 模式拆分：`operations.rs` 原为 2400+ 行 God File，违反高内聚低耦合。
//! 现按职责拆为子模块；`mod.rs` 仅保留 mod 声明与 pub use（AGENTS.md 规则 #9）。

mod support;

/// 逐行 blame 读路径（`git blame --line-porcelain`，编辑器行尾作者注释的数据源）。
pub mod blame;
/// 分支：切换 / 创建 / 删除 / 重命名 / detached checkout。
pub mod branch;
/// 提交与历史改写：提交选中文件、cherry-pick、revert、打 tag。
pub mod commit;
/// 冲突读路径（index unmerged stages → 三侧 + 区域）。
pub mod conflict;
/// Diff 读取：staged / 单文件 / 变更统计。
pub mod diff;
pub mod discard;
/// 文件 / status 查询（porcelain 单一引擎）与近期提交消息。
pub mod files;
/// 仓库信息（分支、provider 检测）。
pub mod info;
/// 提交历史与 ahead-behind。
pub mod log;
/// Git 日志面板的过滤查询 / ref tree / 作者 / 所在分支。
pub mod log_query;
/// 暂存区：stage / unstage（单文件与全量）。
pub mod stage;
/// Stash 栈操作。
pub mod stash;
/// 远端同步（fetch / pull / push）。
pub mod sync;
/// Linked worktree 管理。
pub mod worktree;

pub(crate) use support::has_head;
pub(crate) use support::invalidate_caches;
pub(crate) use support::normalize_branch_ref;
pub(crate) use support::normalize_commit_hash;
pub(crate) use support::resolve_head_hash;
pub use support::resolve_worktree_path;

pub use blame::*;
pub use branch::*;
pub use commit::*;
pub use conflict::*;
pub use diff::*;
pub use discard::*;
pub use files::*;
pub use info::*;
pub use log::*;
pub use log_query::*;
pub use stage::*;
pub use stash::*;
pub use sync::*;
pub use worktree::*;

#[cfg(test)]
mod tests;
