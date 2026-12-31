//! DAP 测试支撑：事件记录器 + 假适配器（TCP DAP 服务器）。
//!
//! 存在的理由（架构基本原则 · 依赖倒置 + TDD 覆盖率门）：会话与编排链路原先强耦合
//! `tauri::AppHandle` 与真实适配器进程，`launch_session` / `set_breakpoints` 的
//! 下发路径 / mute 同步 / 外部源码授权全部无法单测。抽出
//! [`crate::dap::events::DapEventSink`] 端口后，事件出口可以换成 [`RecordingSink`]；
//! 再加上一个说 DAP 帧协议的 [`FakeAdapter`]，整条编排链路可以脱离 Tauri 与真实
//! `dlv`/`lldb` 跑通。
//!
//! 只在 `#[cfg(test)]` 编译。

mod adapter;
mod fixture;
mod helpers;
mod sink;

pub use crate::common::testing::{isolated_state, plain_project_state};
pub use adapter::FakeAdapter;
pub use fixture::DapFixture;
pub use helpers::{bp, bp_disabled, go_launch_config, wait_until};
pub use sink::RecordingSink;
