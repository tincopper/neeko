//! LSP 进程生命周期与 spawn/kill 管线。

use std::io::{Read, Write};
use std::sync::{mpsc, Arc, Condvar, Mutex};

use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::sync::mpsc as tokio_mpsc;

use crate::common::executor::factory::create_executor;
use crate::common::executor::{ExecChild, SpawnOptions};
use crate::common::runtime::AppRuntime;
use crate::lsp::spawn_spec::LspExecContext;

use super::blocking_thread;
use super::stdio::{ChannelReader, ChannelWriter};

/// Long-lived LSP process with sync stdio + kill handle.
pub struct LspProcess {
    stdin: Option<Box<dyn Write + Send>>,
    stdout: Option<Box<dyn Read + Send>>,
    stderr: Option<Box<dyn Read + Send>>,
    kill: Option<Box<dyn FnOnce() + Send>>,
    /// 有界等待进程**自行**退出；宽限期内退出返回 `true`（调用方据此免于强杀）。
    ///
    /// 退出信号门同时被 `kill` 读取：已退出的进程不再发 kill（PID 可能已被复用，
    /// `kill_tree` 误杀别人是真实风险）。
    pub(super) gate: ExitGate,
    /// Best-effort OS / remote process id.
    pub pid: Option<u32>,
}

/// 进程退出信号：`bridge_exec_child` 的收尾任务置位，`kill` 与 `wait_exit` 共用。
///
/// 用 `Condvar` 而不是轮询：等待方在信号到达时被唤醒，超时则自己收口 ——
/// 「等它退」与「超时后杀」之间不需要任何 sleep 猜测。
pub(super) type ExitGate = Arc<(Mutex<bool>, Condvar)>;

pub(super) fn new_exit_gate() -> ExitGate {
    Arc::new((Mutex::new(false), Condvar::new()))
}

/// 置位「进程已退出」并唤醒全部等待者（幂等；锁中毒时放弃置位，等待方按超时收口）。
pub(super) fn mark_exited(gate: &ExitGate) {
    let (lock, wake) = &**gate;
    if let Ok(mut done) = lock.lock() {
        *done = true;
        wake.notify_all();
    }
}

/// 有界等待退出信号：`true` = 已在 `grace` 内退出。
///
/// 锁中毒视同已退出：等待路径绝不能因为一个中毒的布尔值把关闭流程挂住。
///
/// **必须按截止时间循环**：`Condvar::wait_timeout` 可以**虚假唤醒**（POSIX 允许，
/// macOS 实测会 `assert!(elapsed >= grace)` 失败）。单次调用后直接返回 `false`
/// 会让调用方提前 kill —— 那正是本模块要修的「宽限期形同虚设」。
pub(super) fn wait_exited(gate: &ExitGate, grace: std::time::Duration) -> bool {
    let (lock, wake) = &**gate;
    let Ok(mut done) = lock.lock() else {
        return true;
    };
    let deadline = std::time::Instant::now() + grace;
    while !*done {
        let remaining = deadline.saturating_duration_since(std::time::Instant::now());
        if remaining.is_zero() {
            break;
        }
        match wake.wait_timeout(done, remaining) {
            // 虚假唤醒后继续等剩余额度，不得提前收口。
            Ok((guard, _)) => done = guard,
            Err(_) => return true,
        }
    }
    *done
}

impl LspProcess {
    /// Take ownership of stdio handles (for reader/writer threads).
    #[allow(clippy::type_complexity)]
    pub fn take_stdio(
        &mut self,
    ) -> Result<
        (
            Box<dyn Write + Send>,
            Box<dyn Read + Send>,
            Box<dyn Read + Send>,
        ),
        String,
    > {
        let stdin = self
            .stdin
            .take()
            .ok_or_else(|| "LSP stdin already taken".to_string())?;
        let stdout = self
            .stdout
            .take()
            .ok_or_else(|| "LSP stdout already taken".to_string())?;
        let stderr = self
            .stderr
            .take()
            .ok_or_else(|| "LSP stderr already taken".to_string())?;
        Ok((stdin, stdout, stderr))
    }

    /// 有界等待进程自行退出（LSP `exit` 之后的收尾窗口）。
    ///
    /// 返回 `false` = 宽限用尽仍存活，调用方据此 `kill()` 兜底。
    pub fn wait_exit(&mut self, grace: std::time::Duration) -> bool {
        wait_exited(&self.gate, grace)
    }

    /// Kill the language server process (best-effort).
    ///
    /// 已退出的进程**不发** kill：`kill_tree` 面向 PID，而 PID 会被系统回收
    /// （杀一个已退出的句柄只会空转，杀一个被复用的 PID 会误杀无辜进程）。
    pub fn kill(&mut self) {
        if wait_exited(&self.gate, std::time::Duration::ZERO) {
            self.kill = None;
            return;
        }
        if let Some(kill) = self.kill.take() {
            kill();
        }
    }

    /// 无真实进程的测试替身：`exited` 决定退出门状态，`kill` 把「被杀过」记到 `killed`。
    #[cfg(test)]
    pub(crate) fn test_stub(exited: bool, killed: Arc<std::sync::atomic::AtomicBool>) -> Self {
        use std::sync::atomic::Ordering;
        let gate = new_exit_gate();
        if exited {
            mark_exited(&gate);
        }
        Self {
            stdin: None,
            stdout: None,
            stderr: None,
            kill: Some(Box::new(move || killed.store(true, Ordering::SeqCst))),
            gate,
            pid: None,
        }
    }
}

impl Drop for LspProcess {
    fn drop(&mut self) {
        self.kill();
    }
}

/// Spawn an LSP server **in the given execution context**（P2a：cwd / env 与探测同源）。
///
/// Runs on a dedicated OS thread with its own Tokio runtime so it is safe to
/// call from *any* context — including async Tauri commands (where
/// `Handle::block_on` would panic with "cannot start a runtime from within a
/// runtime").
pub(crate) fn spawn_lsp_process(
    ctx: &LspExecContext,
    cmd: &str,
    args: &[&str],
) -> Result<LspProcess, String> {
    let ctx = ctx.clone();
    let cmd = cmd.to_string();
    let args = args.iter().copied().map(String::from).collect::<Vec<_>>();
    blocking_thread(move || {
        let runtime = AppRuntime::from_tauri();
        let args_ref: Vec<&str> = args.iter().map(String::as_str).collect();
        runtime
            .handle()
            .block_on(spawn_lsp_process_async(&ctx, &cmd, &args_ref))
    })
}

async fn spawn_lsp_process_async(
    ctx: &LspExecContext,
    cmd: &str,
    args: &[&str],
) -> Result<LspProcess, String> {
    let env_ref: Vec<(&str, &str)> = ctx
        .env
        .iter()
        .map(|(k, v)| (k.as_str(), v.as_str()))
        .collect();
    // 声明 kill_tree：LSP 服务器常为包装器脚本 + 服务进程（jdtls → JVM），
    // 杀包装器必须连带清理后代，否则孤儿持 workspace 锁。
    let opts = SpawnOptions::new(cmd, args)
        .with_current_dir_if(Some(ctx.cwd.as_str()))
        .with_env(&env_ref)
        .with_kill_tree();
    let child = create_executor(&ctx.target)
        .spawn_with(opts)
        .await
        .map_err(|e| format!("Failed to spawn LSP process: {e}"))?;

    bridge_exec_child(child).await
}

async fn bridge_exec_child(mut child: ExecChild) -> Result<LspProcess, String> {
    let pid = child.pid;
    let (async_stdin, async_stdout, async_stderr) = child.take_stdio();
    let mut async_stdin = async_stdin.ok_or_else(|| "LSP process has no stdin".to_string())?;
    let mut async_stdout = async_stdout.ok_or_else(|| "LSP process has no stdout".to_string())?;
    let mut async_stderr = async_stderr.ok_or_else(|| "LSP process has no stderr".to_string())?;
    let (wait, kill_fn) = child.into_wait_and_kill();

    let (in_tx, mut in_rx) = tokio_mpsc::unbounded_channel::<Vec<u8>>();
    let (out_tx, out_rx) = mpsc::channel::<Vec<u8>>();
    let (err_tx, err_rx) = mpsc::channel::<Vec<u8>>();
    let (kill_tx, kill_rx) = tokio::sync::oneshot::channel::<()>();

    // stdin: sync writer → async process
    tokio::spawn(async move {
        while let Some(chunk) = in_rx.recv().await {
            if async_stdin.write_all(&chunk).await.is_err() {
                break;
            }
            let _ = async_stdin.flush().await;
        }
    });

    // stdout: async process → sync reader
    tokio::spawn(async move {
        let mut buf = vec![0u8; 16 * 1024];
        loop {
            match async_stdout.read(&mut buf).await {
                Ok(0) => break,
                Ok(n) => {
                    if out_tx.send(buf[..n].to_vec()).is_err() {
                        break;
                    }
                }
                Err(_) => break,
            }
        }
    });

    // stderr
    tokio::spawn(async move {
        let mut buf = vec![0u8; 8 * 1024];
        loop {
            match async_stderr.read(&mut buf).await {
                Ok(0) => break,
                Ok(n) => {
                    if err_tx.send(buf[..n].to_vec()).is_err() {
                        break;
                    }
                }
                Err(_) => break,
            }
        }
    });

    // lifecycle: kill signal or natural exit
    let exit_gate = new_exit_gate();
    let gate_for_lifecycle = Arc::clone(&exit_gate);
    tokio::spawn(async move {
        tokio::select! {
            _ = kill_rx => {
                let _ = kill_fn().await;
            }
            _ = wait => {}
        }
        mark_exited(&gate_for_lifecycle);
    });

    let gate_for_kill = Arc::clone(&exit_gate);
    let kill = Box::new(move || {
        if wait_exited(&gate_for_kill, std::time::Duration::ZERO) {
            return;
        }
        let _ = kill_tx.send(());
        // Best-effort wait so pipes drain (avoid zombies on local/WSL).
        let _ = wait_exited(&gate_for_kill, std::time::Duration::from_secs(2));
    });

    Ok(LspProcess {
        stdin: Some(Box::new(ChannelWriter { tx: in_tx })),
        stdout: Some(Box::new(ChannelReader::new(out_rx))),
        stderr: Some(Box::new(ChannelReader::new(err_rx))),
        kill: Some(kill),
        gate: exit_gate,
        pid,
    })
}
