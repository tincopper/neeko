//! Pi rpc 会话：握手、事件泵、请求分派。
//!
//! 本文件只做 `mod` 声明与 re-export（红线 9）。按**拥有的数据**拆分：
//!
//! | 文件 | 拥有的东西 |
//! | --- | --- |
//! | [`state`] | `PiSession` 字段 + `AgentSession` 状态机 + `absorb` 事件账本 |
//! | [`lifecycle`] | 握手 + 会话构造 + 请求 pump 启动 |
//! | [`request`] | 页面请求 → pi 命令（模型切换 / 配置项 / 审批回写） |
//! | [`projection`] | RPC 响应 → `StreamEvent` 投影（stats / config） |
//!
//! 原文件头的三层职责说明保留如下：
//!
//! ```text
//! process/    进程 I/O + 响应配对（不认识 StreamEvent）
//! translate.rs 单条事件 → StreamEvent（纯函数，无状态）
//! session/     状态（ConfigOptionsState）+ 握手 + 请求分派
//! ```
//!
//! 状态放这里的理由：`configOptions` 是**会话状态**而不是一次性载荷（见
//! `session_config.rs` 的 `ConfigOptionsState` 文档）。进程层不该知道它，
//! 翻译层是纯函数不能持有它 —— 只有会话层同时需要「读它来判断要不要发命令」
//! 与「写它来保持与 pi 的真实状态一致」。

mod lifecycle;
mod projection;
mod request;
mod state;

#[cfg(test)]
mod tests;

pub use state::PiSession;
