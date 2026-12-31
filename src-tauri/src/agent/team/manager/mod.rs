//! `TeamManager` 的模块拆分。
//!
//! 状态 / 唤醒 / 锁守卫在 [`core`]，角色库在 [`roles`]，只读访问在 [`queries`]，任务迁移在
//! [`tasks`]，成员信号与租约回收在 [`signals`]，团队 / 成员生命周期在 [`lifecycle`]，关闭与
//! 归档在 [`close`] / [`archive`]，启动归位在 [`reconcile`]。本文件只做 `mod` 声明与
//! re-export（红线 9）。

mod archive;
mod close;
mod core;
mod lifecycle;
mod queries;
mod reconcile;
mod roles;
mod signals;
mod tasks;
mod wake;

#[cfg(test)]
mod tests;

pub use core::{
    TaskCounts, TeamManager, EVENT_BLOCKED, EVENT_BOOT_RECONCILE, EVENT_CLAIM, EVENT_CLOSE_BEGIN,
    EVENT_CLOSE_MEMBER, EVENT_CLOSE_REQUEST, EVENT_CLOSE_TEAM, EVENT_FORCE_DONE, EVENT_ISSUE_TOKEN,
    EVENT_RECLAIM, EVENT_RENAME_TEAM, EVENT_RETARGET_WORKSPACE, EVENT_RETRY, EVENT_SIGNAL,
    EVENT_UPDATE, RECONCILE_ACTOR,
};
pub use reconcile::{BootReconcile, TeamReconcile};
pub use wake::TeamWake;
