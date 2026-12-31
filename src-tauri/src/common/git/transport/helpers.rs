//! 跨 transport 共享的执行原语：仓库守卫、argv 拼装、流式 spawn 与输出收敛。

use std::time::Duration;

use anyhow::Result;

use crate::common::executor::factory::{create_executor, ExecTarget};
use crate::common::executor::{
    collect_child_output_streaming_cancellable, ExecError, ExecOutput, SpawnOptions,
};

use super::cancel::GitSyncHandle;
use super::contract::GitTransport;
use super::error::{classify_stderr, GitExecError};
use super::options::GitRunHooks;

// ── Shared helper ──────────────────────────────────────────────────────────

/// 「这是不是 git 仓库」的**跨传输**守卫（`local::assert_git_repo` 的 transport 版）。
///
/// `local::assert_git_repo` 只探测**宿主机**文件系统，对 WSL / SSH 路径必然误判
/// （路径不在本机）—— 它自己的文档注释也写明「Not for remote work trees」。
/// 跨传输的调用方必须走这里：`GitTransport::is_git_repo` 按目标环境分派真实探测
/// （Local → 宿主 `.git` 探测，WSL / SSH → 远端 `test -e <path>/.git`）。
///
/// 事故形态（2026-12）：`get_git_info` / `get_git_branch_info` 无条件调了
/// `assert_git_repo_async`，于是**每一条**远程 / WSL 项目的 git 刷新都在宿主机上
/// 判「不是 git 仓库」—— 远端仓库明明存在（`git rev-parse` 在 VM 里返回 true），
/// 侧栏却永远拿不到分支，控制台只留一条 `Unknown error: not a git repository`。
pub async fn ensure_git_repo(transport: &dyn GitTransport, work_dir: &str) -> Result<()> {
    if transport.is_git_repo(work_dir).await {
        Ok(())
    } else {
        anyhow::bail!("not a git repository: {work_dir}")
    }
}

/// 拼 git argv：`-c k=v` 配置项在前，用户 args 在后。
///
/// 纯函数，供 golden 测试钉住「迁移前逐字一致」的 argv 形态（尤其是**不**插入 `--`，
/// 见 `.trellis/tasks/10-07-unify-command-execution/design.md` §5.3）。
pub(crate) fn build_git_argv(config_args: Vec<String>, args: &[&str]) -> Vec<String> {
    config_args
        .into_iter()
        .chain(args.iter().map(ToString::to_string))
        .collect()
}

/// 共享的「spawn → 流式采集 →（可选）墙钟 / 取消」核心。
///
/// Local / WSL / SSH 完全同构：调用方只给 `SpawnOptions`（命令 + 参数 + cwd + env），
/// 「怎么跑」（要不要 shell、哪个 shell、如何 `cd`）由 executor 按执行目标决定 —— 传输层
/// 不再感知 shell（红线 2）。生命周期（`kill_tree` 树杀、取消赛跑、错误映射）保留在此。
///
/// `label` 用于取消 / 超时错误文案；`timeout: None` = 无墙钟（长操作，
/// 见 [`super::timeouts::git_command_timeout`]）。
pub(crate) async fn run_spawn_streaming(
    target: &ExecTarget,
    opts: SpawnOptions<'_>,
    label: &str,
    timeout: Option<Duration>,
    hooks: GitRunHooks,
) -> Result<ExecOutput> {
    let cancelled = || anyhow::anyhow!("git command cancelled: {label}");
    if hooks
        .cancel
        .as_ref()
        .is_some_and(GitSyncHandle::is_cancelled)
    {
        return Err(cancelled());
    }

    let executor = create_executor(target);
    let child = executor
        .spawn_with(opts.with_kill_tree())
        .await
        .map_err(|e| anyhow::anyhow!("git command failed to spawn: {}", e))?;
    // 退出收敛登记已由 `ExecChild::new_with_pid` 按 `kill_tree` 自动完成 ——
    // 这里**不再**手动 `register(child.kill_action())`（那会造出同一进程的两条登记）。
    // 登记的生命周期 ≡ kill 句柄：下面 `collect_child_output_streaming_cancellable`
    // 拆出的 `KillFn` 存活期间它就一直在表里，`kill_all_live` 驱动的是**同一个**动作。

    let GitRunHooks { on_output, cancel } = hooks;
    let cancel = async move {
        match cancel {
            Some(handle) => handle.cancelled().await,
            None => std::future::pending::<()>().await,
        }
    };
    let collect = collect_child_output_streaming_cancellable(child, on_output, cancel);
    let output = match timeout {
        Some(limit) => tokio::time::timeout(limit, collect).await.map_err(|_| {
            anyhow::anyhow!("git command timed out after {}s: {label}", limit.as_secs())
        })?,
        None => collect.await,
    }
    .map_err(|e| match e {
        // 取消路径是 Killed 的唯一预期来源（超时只停止等待、不杀进程）。
        ExecError::Killed => cancelled(),
        other => anyhow::anyhow!("failed to collect git output: {}", other),
    })?;
    Ok(output)
}

/// 把 [`ExecOutput`] 收敛成 `run_git*` 的返回值：非零退出 ⇒ 携带真实 stderr / stdout /
/// exit_code 的 [`GitExecError`]；成功 ⇒ stdout 文本。三 transport 共用同一语义。
pub(crate) fn finish_git_output(output: ExecOutput, command: &str) -> Result<String> {
    let stdout = String::from_utf8_lossy(&output.stdout).to_string();
    if output.exit_code != 0 {
        let stderr = String::from_utf8_lossy(&output.stderr).to_string();
        return Err(GitExecError {
            kind: classify_stderr(&stderr),
            stderr,
            stdout,
            command: command.to_string(),
            exit_code: output.exit_code,
        }
        .into());
    }
    Ok(stdout)
}
