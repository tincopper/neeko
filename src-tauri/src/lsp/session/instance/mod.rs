//! One LSP language-server session: spawn, I/O threads, request/response.
//!
//! 按「谁拥有这份数据」拆成同级模块（红线 9：本文件只做 `mod` 声明与 `pub use`）：
//! 会话身份与生命周期操作在 [`session`]，装配 / 握手在 [`spawn`]，reader 线程在
//! [`reader`]，能力声明在 [`capabilities`]，事件发布在 [`events`]，在途请求的
//! 等待与摘除在 [`pending`]。

mod capabilities;
mod events;
mod pending;
mod reader;
mod session;
mod spawn;

#[cfg(test)]
mod tests;

pub(crate) use events::{emit_session_error, publish_status};
pub(crate) use session::{LspSession, SessionPlumbing};
