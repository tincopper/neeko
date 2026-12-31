//! Spawn LSP servers in Local / WSL / SSH environments via the unified executor.
//!
//! Bridges async [`ExecChild`] stdio to synchronous [`Read`]/[`Write`] so the
//! existing LSP reader/writer threads keep working.
//!
//! 按「谁拥有这份数据」拆成同级模块（红线 9：本文件只做 `mod` 声明与 `pub use`）：
//! 进程生命周期与 spawn/kill 管线在 [`lifecycle`]，同步 stdio 适配器在 [`stdio`]，
//! 命令执行内核与探测判据在 [`command`]，JDK home 解析在 [`java_home`]。

mod command;
mod java_home;
mod lifecycle;
mod stdio;

#[cfg(test)]
mod tests;

pub use command::CommandRun;
pub use java_home::resolve_java_home;
pub use lifecycle::LspProcess;

pub(crate) use command::{
    blocking_thread, classify_probe_run, probe_command, run_command_streaming, ProbeVerdict,
};
pub(crate) use lifecycle::spawn_lsp_process;
