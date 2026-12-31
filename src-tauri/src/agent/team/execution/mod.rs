//! **决策 → 执行**的交接面：启动计划（纯函数）+ 执行层端口 + 回复的副作用映射。
//!
//! # 为什么单独成文件
//!
//! `mcp::dispatch` 只决定（准入 + 落库）。执行层真正需要的是三件套：**cwd / env / 启动参数**。
//! 把这三件套的推导做成**纯函数**，执行层（组合根）就只剩「算计划 → 调 terminal 起 PTY」，
//! 而最后那一步是唯一无法单测的部分（要 `AppHandle`）。
//!
//! # 三个组成部分，各管一件事
//!
//! | 组成 | 是什么 | 为什么在这一层 |
//! | --- | --- | --- |
//! | [`plan_member_spawn`] | 纯函数：成员行 → `cwd` / `env` / `args` / `credentials_env` / `config_dir` | 全部输入可从库重建，可直测 |
//! | [`MemberExecutor`] / [`CredentialLedger`] | 端口：进程副作用与凭证签发 | 端点只该「交出结论」，不该认识 PTY / 项目库 / 门 |
//! | [`Effect`] / [`apply_effect`] | 领域副作用 → 动手（起进程 / 投递 / 关闭）| 换一处 = 换全部；散在 handler 里会漂移 |
//!
//! 依赖方向：本文件只依赖 `admission`（per-CLI 数据）与 `mcp::protocol`（wire 常量），**不认识**
//! `AppHandle` / `TerminalRouter` / `AppStateWrapper` —— 那三样只在组合根的
//! [`crate::app::team_executor`] 里出现（红线 3 与依赖倒置同时成立）。
//! # 输入全部来自**已落库的行**
//!
//! 工具返回只带 `member_id` / `tier` / `unverified`（红线 14 的输出侧），所以这里的每一个
//! 输入都必须能从持久化的成员行重新算出来：`member.workspace` → cwd、`member.agent_id` →
//! 准入表那一行、`identity::member_env` → env、`approval_policy` → 旁路参数。少一个字段就
//! 等于执行层推不出来 —— 判据在 `mcp::dispatch` 的
//! `member_row_carries_everything_the_executor_needs`。
//!
//! # 阻塞（红线 3）
//!
//! [`plan_member_spawn`] 会 `canonicalize`（红线 8 的消费点），那是阻塞 I/O：**调用方必须
//! 在阻塞池里调它**。本模块自身不 `spawn`（同 `TeamManager` 的取舍）。

//! # 模块划分（按各自拥有的数据，不按行数）
//!
//! - [`spawn`]：启动计划（纯函数：成员行 → `cwd` / `env` / `args` / `credentials_env` /
//!   `config_dir`）与 MCP 配置 JSON；
//! - [`workspace`]：工作区落地与仓库身份（红线 8）—— 团队根 ↔ 成员 cwd、执行环境来源；
//! - [`ports`]：执行层端口（[`MemberExecutor`] / [`CredentialLedger`]）；
//! - [`effect`]：领域副作用（[`Effect`]）与唯一编排点 [`apply_effect`]；
//! - [`close`]：关闭计划、动手那一半与失败分类。
//!
//! 本文件只做 `mod` 声明与 re-export（红线 9）。

mod close;
mod effect;
mod ports;
mod spawn;
mod workspace;

#[cfg(test)]
mod tests;

pub(crate) use close::join_ids;
pub use close::{plan_close, CloseOutcome, ClosePlan};
pub use effect::{apply_effect, start_member, Effect, EffectOutcome};
pub use ports::{CredentialLedger, MemberExecutor};
pub use spawn::{mcp_config_json, plan_member_spawn, ConfigDirPlan, SpawnPlan, TEAM_SERVER_NAME};
pub use workspace::{environment_source, workspace_cwd, EnvironmentSource};
