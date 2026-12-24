//! 无会话注释翻译：headless 一次性执行 + OpenCode 临时会话 + hook 静音。
//!
//! `mod.rs` 只做声明与导出（红线 9）；业务落在各同级文件。

mod mute;
mod process_once;
mod profile;
mod service;
mod session_once;
mod types;

#[cfg(test)]
pub(crate) use mute::is_native_session_muted;
pub(crate) use mute::{is_suppressed_hook, mute_native_session};
pub use service::*;
pub use types::TranslationRequest;
