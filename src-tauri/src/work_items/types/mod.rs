//! 工作项域值类型 —— **纯数据 + 纯函数**（持久化与 IPC 两侧共用一份）。
//!
//! 三条结构性约束（与 `agent/team/types/` 同一套口径）：
//!
//! 1. 本文件只放数据与**纯函数**（阶段轨派生、枚举 ↔ 落库文本、载荷截断）。阶段流转的
//!    *判定* 在 [`crate::work_items::manager`]，持久化在 [`crate::work_items::store`] ——
//!    两份判断迟早会分叉。
//! 2. 时间一律 `i64` epoch 毫秒；结构体 `camelCase`（IPC 面向），枚举 `snake_case`
//!    （变体名同时也是落库的 TEXT 值：**改名即迁移**）。
//! 3. 枚举的落库文本只有 [`Priority::as_str`] 这一族一个来源。serde 的 `rename_all` 是
//!    第二份表示，判据 `every_enum_serialises_as_its_stored_text` 把两者钉在一起 ——
//!    否则「库里写 `running`、线上发 `Running`」这类漂移没有任何编译期信号。
//!
//! # 这一层**不认识**第三方 provider
//!
//! 本文件描述的是 Local Provider 的规范模型（design §3.2.1）。GitHub / Linear 的 DTO
//! 属于 provider 层，它们要映射到这里的字段而不是相反 —— 让本地模型背着「PR 的
//! `reviewDecision`」这类字段，等于把 MVP 之外的能力写进库的 schema。
//!
//! 按域分组：工作项实体与写入口在 `work_item`，阶段轨在 `stage`，流转边在 `transition`，
//! 执行记录在 `run`。本文件只做 `mod` 声明与 re-export（红线 9）。

mod run;
mod stage;
mod transition;
mod work_item;

#[cfg(test)]
mod tests;

pub use run::{
    truncate_label, NewRun, RunMode, RunRef, RunRefKind, RunSnapshot, RunState, WorkItemRun,
    RUN_LABEL_MAX_CHARS,
};
pub use stage::{StagePlan, DEFAULT_STAGES};
pub use transition::{StageDriver, StageTransition};
pub use work_item::{CreateWorkItem, Priority, UpdateWorkItem, WorkItem};
