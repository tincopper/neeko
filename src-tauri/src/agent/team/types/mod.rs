//! 团队域值类型 —— **纯数据，无行为**（design.md §2 逐条落地）。
//!
//! 三条结构性约束：
//!
//! 1. 本文件只放数据。状态迁移在 [`crate::agent::team::completion`]，租约计算在
//!    [`crate::agent::team::lease`] —— 两者都是纯函数，才能做到 100% 分支覆盖。
//! 2. `channel` 与 `result_channel` **必须分开**（design §4.4）：grok 就是「能收不能报」的
//!    反例；合成一个字段会逼着实现按 CLI 名分支，违反红线 15。
//! 3. 时间戳一律 `i64` epoch 毫秒（与既有 store 的口径一致）。
//!
//! 序列化口径：结构体 `camelCase`（IPC 面向），枚举 `snake_case`（与
//! `StreamEvent` / `NotificationClass` 一致）。枚举的变体名同时也是落库的 TEXT 值
//! （见 `store::text_of`），所以**改名即迁移**，不要随手改。

mod member;
mod roles;
mod task;
mod team;

#[cfg(test)]
mod tests;

pub use member::{
    AdmissionTier, ApprovalPolicy, McpInjection, MemberRole, MemberSignal, MemberState, Persona,
    ResultChannel, TeamMember, TeamPrincipal, WorkerChannel,
};
pub use roles::{AgentRoleHint, RolePreset};
pub use task::{Artifact, ArtifactKind, DoneVerification, TaskRef, TeamTask, TeamTaskState};
pub use team::{Team, TeamConfig, TeamState, Workspace, DEFAULT_MAX_MEMBERS, MAX_MEMBERS_LIMIT};
