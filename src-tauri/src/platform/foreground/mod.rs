//! 前台进程组的平台差异集中化（红线 10）。
//!
//! 统一接口：[`shell_is_in_foreground`] 回答一个**二值事实** ——
//! 「这条 PTY 的前台进程组是 shell 自己吗」。
//!
//! 它是纯 shell 会话状态的**唯一**来源（`live_sessions::wiring::pty`），语义见
//! `.trellis/spec/backend/live-sessions-state.md`「纯 shell 的来源：前台进程组」。
//!
//! # 为什么是 `Option<bool>` 而不是 `bool`
//!
//! `None` = **问不到**（平台没有这个概念 / fd 无效 / 会话已退出）。调用方据此
//! 不发任何信号、退回静默窗口。把"问不到"折叠成 `false`（"在跑"）或 `true`（"空闲"）
//! 都会造出一条没有证据的结论 —— 那正是本判据要消灭的推断。
//!
//! # 平台覆盖
//!
//! | 平台 | 实现 | 依据 |
//! |------|------|------|
//! | Unix（macOS / Linux） | `tcgetpgrp(master_fd)` | 终端驱动维护的前台进程组 |
//! | 其余（Windows 等） | 恒 `None` | ConPTY 没有等价概念；**不做部分支持** |
//!
//! Windows 的 `None` 不是"未实现"，是有意的结论：没有可信的等价物时，
//! 硬凑出来的 `bool` 会给出比"未知"更坏的断言。

#[cfg(unix)]
mod unix;
#[cfg(unix)]
pub use unix::*;

#[cfg(not(unix))]
mod default;
#[cfg(not(unix))]
pub use default::*;
