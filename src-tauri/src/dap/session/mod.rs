//! DAP 会话模块拆分。
//!
//! 会话状态机与事件分发在 [`core`]，启动 / 握手 / 终止生命周期在 [`lifecycle`]，
//! 栈 / 源码 / 变量查询与响应投影在 [`inspect`]，断点装载与投影在 [`breakpoints`]。
//! 本文件只做 `mod` 声明与 re-export（红线 9）。

mod breakpoints;
mod core;
mod inspect;
mod lifecycle;

#[cfg(test)]
mod tests;

pub use core::DapSession;
