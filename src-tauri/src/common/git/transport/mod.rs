//! Git execution transport abstraction (local and network execution with error classification).
//!
//! 按「谁拥有这份数据」拆成同级模块（红线 9：本文件只做 `mod` 声明与 `pub use`）：
//! 超时策略在 [`timeouts`]，错误分类在 [`error`]，执行参数 / 钩子在 [`options`]，
//! trait 契约在 [`contract`]，共享执行原语在 [`helpers`]，
//! `ExecTarget` 的 trait 实现在 [`exec_target`]。

pub mod cancel;
pub mod local;
pub mod ssh;
pub mod wsl;

mod contract;
mod error;
mod exec_target;
mod helpers;
mod options;
mod timeouts;

#[cfg(test)]
mod tests;

pub use cancel::{GitSyncGuard, GitSyncHandle, GitSyncSlots};
pub use contract::GitTransport;
pub use error::{classify_stderr, ErrorKind, GitExecError};
pub use helpers::ensure_git_repo;
pub use options::{GitExecOptions, GitRunHooks};

pub(crate) use helpers::{build_git_argv, finish_git_output, run_spawn_streaming};
pub(crate) use timeouts::{git_command_timeout, GIT_TERMINAL_PROMPT, LOCAL_GIT_TIMEOUT};
