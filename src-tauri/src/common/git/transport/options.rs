//! git 执行参数：环境变量 / 额外配置，以及流式输出与取消钩子。

use crate::common::executor::ExecChunkSink;

use super::cancel::GitSyncHandle;

// ── Execution options ──────────────────────────────────────────────────────

/// Execution options for git subprocess: environment variables and `-c key=val` config.
///
/// Use `Default::default()` for the default behaviour (no env, no extra config).
#[derive(Default)]
pub struct GitExecOptions<'a> {
    /// Environment variables to inject into the git process.
    pub env: &'a [(&'a str, &'a str)],
    /// Extra `-c key=val` config entries prepended to the git command.
    pub extra_config: &'a [(&'a str, &'a str)],
}

impl<'a> GitExecOptions<'a> {
    /// Render `extra_config` as `["-c", "key=val", "-c", "key=val", ...]` args.
    pub(crate) fn config_args(&self) -> Vec<String> {
        let mut out = Vec::new();
        for (k, v) in self.extra_config {
            out.push("-c".to_string());
            out.push(format!("{}={}", k, v));
        }
        out
    }
}

// ── Run hooks ──────────────────────────────────────────────────────────────

/// 一次 git 运行的 Console 出口与取消句柄。
///
/// 缺省（[`GitRunHooks::none`]）= 无流式、不可取消：读类命令的常规路径。
/// 长操作由命令层装配 `on_output`（事件发射）与 `cancel`（单飞槽里的句柄）。
///
/// `cancel` 持有 `GitSyncHandle`（watch sender/receiver 的廉价 `Clone`）而非借用：
/// 命令层可在 `begin_git_run` 里一次性产出 hooks，无需自引用生命周期。
#[derive(Clone)]
pub struct GitRunHooks {
    /// 输出块回调（stdout/stderr 按 UTF-8 边界成块到达）。
    pub on_output: Option<ExecChunkSink>,
    /// 取消句柄；触发时杀掉进程树并让本次运行以取消错误结束。
    pub cancel: Option<GitSyncHandle>,
}

impl GitRunHooks {
    /// 无流式、不可取消。
    #[must_use]
    pub const fn none() -> Self {
        Self {
            on_output: None,
            cancel: None,
        }
    }
}
