//! 团队域持久化：`team` / `team_member` / `team_task` / `team_event`（审计）。
//!
//! # 这一层**没有**业务判断
//!
//! 状态迁移的唯一入口是 [`crate::agent::team::manager::TeamManager`]。本文件只做
//! CRUD + 一次 schema 迁移，所以「谁能把任务改成 done」这类问题在这里找不到答案
//! —— 那是刻意的：两份判断迟早会分叉。
//!
//! # 两处**刻意**放在持久化边界的东西
//!
//! 1. [`clamp_summary`]：红线 4 的 4 KiB 硬上限。放在最外层写入点，任何调用方都绕不过
//!    （放在 manager 里就会漏掉「未来新增的第二个写入路径」）。
//! 2. 枚举 ↔ TEXT 的编码：库里存**人可读**的 snake_case（`in_progress`），
//!    而不是带引号的 JSON（`"in_progress"`）。design §1.2 把「`sqlite3` 可直接查」列为
//!    后端持有的收益之一，带引号的列会把这个收益吃掉。
//!
//! # 单元约定
//!
//! 表里所有时间都是 **epoch 毫秒**；只有 `team_task.lease_ttl` 是秒（给人看的口径）。
//!
//! # 模块拆分
//!
//! 门面 / 连接池在 `core`，schema 迁移在 `migrations`，roster（团队 / 成员）在 `teams` /
//! `members`，角色库在 `roles`，任务板在 `tasks`，审计在 `events`，行 ↔ 结构体的映射在
//! `serialize`。本文件只做 `mod` 声明与 re-export（红线 9）。

mod core;
mod events;
mod members;
mod migrations;
mod roles;
mod serialize;
mod tasks;
mod teams;

#[cfg(test)]
mod tests;

pub use core::{clamp_summary, clamp_task_summary, TeamStore, SUMMARY_MAX_BYTES};
pub use events::TeamEventRecord;
pub use migrations::{
    v13_to_v14, v14_to_v15, v15_to_v16, v16_to_v17, v18_to_v19, v19_to_v20, v20_to_v21, v21_to_v22,
    v22_to_v23, v23_to_v24,
};
