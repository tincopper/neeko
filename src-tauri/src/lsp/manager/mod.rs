//! LSP session manager: lifecycle, plugin discovery, diagnostics, and auto-start policies.
//!
//! 按「谁拥有这份数据」拆成同级模块（红线 9：本文件只做 `mod` 声明与 `pub use`）：
//! 类型 / 共享原语在 [`core`]，文档登记表在 [`documents`]，会话创建在 [`creation`]，
//! 请求派发在 [`request`]，关闭序列在 [`close`]，项目生命周期在 [`project`]，
//! 设置在 [`settings`]，只读查询在 [`access`]，外部根在 [`external`]，
//! 写回观测在 [`metadata`]。

mod access;
mod close;
mod core;
mod creation;
mod documents;
mod external;
mod metadata;
mod project;
mod request;
mod settings;

#[cfg(test)]
mod tests;

pub use core::should_restart;
pub use core::LspManager;

#[cfg(test)]
pub(crate) use close::{shutdown_and_exit, shutdown_and_exit_with};
#[cfg(test)]
pub(crate) use core::{
    compute_restart_delay, did_open_action, session_key, DidOpenAction, LSP_SERVER_LOGS_MAX_BYTES,
    MAX_RESTART_COUNT,
};
#[cfg(test)]
pub(crate) use settings::settings_touch_effective;

pub use super::profile::ProjectLanguageProfile;
