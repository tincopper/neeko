//! 团队成员执行者的**生产实现**（[`crate::agent::team::execution::MemberExecutor`] 的唯一 impl）。
//!
//! # 为什么在组合根（`app/`）而不是团队域
//!
//! 它要同时认识四样东西：`AppStateWrapper`（团队管理器 + terminal 路由 + 项目库）、
//! `AppHandle`（PTY 需要）、团队端点的 URL、`AgentManager`（成员要启动哪个程序）。把这四样
//! 放进团队域会让 `agent::team` → `app_state` → `agent::team` 成环。组合根是唯一同时认识
//! 两端的地方 —— 与 hooks 的 `ExtraConsumer` 接线同一个判据。
//!
//! 域侧只留**契约**（`execution::{MemberExecutor, CredentialLedger}` 与纯函数计划），
//! 因此那个域仍然可以在没有 `AppHandle`、没有 HTTP 的情况下被单测驱动。
//!
//! # 一次 spawn 的六步
//!
//! ```text
//! 端点坐标        → 起进程前就知道「成员该连哪里」；端点没起来直接拒绝
//! 成员行 / 团队行  → 内存镜像（锁内无 I/O）
//! 项目环境        → 由团队行给出的项目 id 查表（旧行退回团队根前缀）
//! 启动计划        → 纯函数 + canonicalize（I/O ⇒ 阻塞池）
//! 配置目录        → 只有 `ConfigDir` 档有：mkdir + 符号链接镜像 + 该 CLI 自己的 `mcp add`
//! create_session  → 起 PTY（`Argv` 形态：不经 shell，无引号规则）
//! 回填 terminal_id→ 成员从此可被 `team_send` 投递（写库 ⇒ 阻塞池）
//! ```
//!
//! # 红线 3
//!
//! `plan_member_spawn`（`canonicalize`）、配置目录的全部 fs / 进程动作、
//! `set_member_terminal`（SQLite）与投递的 `150ms` 等待全部在 `AppRuntime::spawn_blocking` 里。
//! 只有 `create_session` 是 async。
//!
//! # 配置目录的归属（清理归谁）
//!
//! 隔离目录里有一份成员 token 的明文（CLI 自己写出的 `mcp.json`），所以它**不能被忘掉**：
//!
//! | 时机 | 谁清 |
//! | --- | --- |
//! | `mcp add` 或镜像失败 | 本文件的 [`provisioning::provision_config_dir`]（失败即删，不留残留）|
//! | PTY 起进程失败 | 本文件的 `spawn`（删掉刚 provision 的目录）|
//! | 成员/团队关闭 | `PtyMemberExecutor::close`（只关 PTY），行归档与凭证作废在团队域 |
//!
//! 成功路径**不在这里删**：目录还要给那个还在跑的成员进程读。

mod executor;
mod provisioning;

#[cfg(test)]
mod tests;

pub use executor::PtyMemberExecutor;
