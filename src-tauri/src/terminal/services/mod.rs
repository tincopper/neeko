//! Terminal PTY pipeline services。
//!
//! 按职责拆成同级模块（红线 9：本文件只做 `mod` 声明与 re-export）：
//! 运行根解析在 [`run_root`]，管线编排与 watcher 在 [`pipeline`]，输入/输出线程在 [`io`]，
//! PTY handle 生命周期在 [`handle`]，子进程终止在 [`process`]，shell 解析与远端脚本在
//! [`shell`]，日志 helper 在 [`logging`]。

mod handle;
mod io;
mod logging;
mod pipeline;
mod process;
mod run_root;
mod shell;

#[cfg(test)]
mod tests;

pub use logging::{log_error, log_info};
pub use run_root::{is_within_workspace_root, resolve_terminal_cwd};

#[cfg(test)]
pub(crate) use shell::remote_shell_prefix;
pub(crate) use shell::remote_shell_script;

pub(super) use handle::{close_pty_handle, create_pty};
pub(super) use pipeline::spawn_pty_pipeline;
pub(super) use shell::build_local_shell_cmd;
