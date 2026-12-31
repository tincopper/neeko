//! 命令执行内核与探测形态判据。

use std::sync::{mpsc, Arc};

use tokio::io::{AsyncBufReadExt, BufReader};

use crate::common::executor::factory::create_executor;
use crate::common::executor::{BoxAsyncRead, SpawnOptions};
use crate::common::runtime::AppRuntime;
use crate::lsp::spawn_spec::LspExecContext;

/// 输出行回调（`None` = 只收集、不转发）。
type LineCallback = Box<dyn FnMut(&str) + Send>;

/// 输出行回调的共享句柄（`capture = false` 时由 `run_command_core` 写入；
/// 无转发需求时内部填 no-op 实现，保持泵逻辑单一）。
type LineSink = Arc<parking_lot::Mutex<LineCallback>>;

/// 一次命令运行的产出。**转发模式**（`capture = false`）下 `stdout`/`stderr`
/// 恒为空 —— 调用方只要退出码。
#[derive(Debug)]
pub struct CommandRun {
    /// 进程退出码。
    pub exit_code: i32,
    /// 完整 stdout（转发模式下恒为空）。
    pub stdout: String,
    /// 完整 stderr（转发模式下恒为空）。
    pub stderr: String,
}

/// 命令运行的失败形态：区分「执行不了」与「超时」——探测形态判据的输入
/// （见 `classify_probe_run`）。超时是弱信号（慢启动），不得当作不可运行。
#[derive(Debug)]
pub(crate) enum CommandError {
    /// spawn 失败 / 进程管线失败（ENOENT / EACCES / target 不可达 / 管道异常）。
    Failed(String),
    /// 超时（子进程已按进程组杀）。
    TimedOut(String),
}

impl std::fmt::Display for CommandError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            CommandError::Failed(message) | CommandError::TimedOut(message) => f.write_str(message),
        }
    }
}

impl From<String> for CommandError {
    fn from(message: String) -> Self {
        CommandError::Failed(message)
    }
}

/// 探测结果的形态判据（P2b，方案 A「分形」）。纯数据、无 I/O、无 LSP 依赖 ——
/// 「形态」而非「语言」决定处置（红线 15：新增语言服务器零逻辑改动）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum ProbeVerdict {
    /// `Ok(0)`：正常应答（解析元数据）。
    Answered,
    /// 执行不了（spawn / 管线失败）：真实启动会以**同一错误**失败，不必白跑一次
    /// spawn —— 直接失败。
    NotRunnable { reason: String },
    /// 非零退出 + stderr 非空：可执行但拒绝应答（如版本管理器代理）——
    /// 证据入诊断与失败消息，但**不**拒绝启动（「不支持 `--version`」的服务器
    /// 不得被误杀，由真实 spawn + 握手兜底）。
    Refused { evidence: String },
    /// 非零 + stderr 空 / 超时：弱信号，仅记录，不判定任何失败。
    Weak { note: String },
}

/// design §2.2 形态表：把一次探测运行（或失败）归类。**唯一判据点**。
#[must_use]
pub(crate) fn classify_probe_run(run: &Result<CommandRun, CommandError>) -> ProbeVerdict {
    match run {
        Err(CommandError::TimedOut(message)) => ProbeVerdict::Weak {
            note: message.clone(),
        },
        Err(CommandError::Failed(reason)) => ProbeVerdict::NotRunnable {
            reason: reason.clone(),
        },
        Ok(run) if run.exit_code == 0 => ProbeVerdict::Answered,
        Ok(run) => {
            let stderr = run.stderr.trim();
            if stderr.is_empty() {
                ProbeVerdict::Weak {
                    note: format!("exited with code {} and no stderr", run.exit_code),
                }
            } else {
                ProbeVerdict::Refused {
                    evidence: stderr.to_string(),
                }
            }
        }
    }
}

/// 命令运行内核 —— [`run_command_blocking`] 与 [`run_command_streaming`] 的
/// **唯一实现**（此前两者各自 spawn/泵/wait，超时+组杀只修在一边）。
///
/// 专用 OS 线程 + 独立 Tokio runtime（[`blocking_thread`]；**禁止在 async driver
/// 线程直调**）→ 经 [`crate::core::exec`] facade spawn → 并发泵 stdout/stderr → wait。
/// `timeout` 到期按**进程组**杀（`apply_child_flags` 已让子进程自成一组），包装器
/// 脚本拉起的后代一并清理，不留孤儿。
///
/// 输出消费：
/// - `capture = true`：逐行累加全文（按行原样拼接，字节保真），返回 stdout/stderr；
/// - `capture = false`：不保留全文（安装类命令输出量大，累积无意义），仅经
///   `on_line` 逐行转发。
fn run_command_core(
    ctx: &LspExecContext,
    cmd: &str,
    args: &[&str],
    timeout: Option<std::time::Duration>,
    capture: bool,
    on_line: Option<LineCallback>,
) -> Result<CommandRun, CommandError> {
    let ctx = ctx.clone();
    let cmd = cmd.to_string();
    let args = args.iter().copied().map(String::from).collect::<Vec<_>>();
    blocking_thread(move || {
        let runtime = AppRuntime::from_tauri();
        let args_ref: Vec<&str> = args.iter().map(String::as_str).collect();
        runtime.handle().block_on(async move {
            /// 逐行泵：转发（trim 尾后的非空行）+（capture 时）累加原行。
            async fn pump(
                reader: BoxAsyncRead,
                acc: Arc<parking_lot::Mutex<String>>,
                capture: bool,
                sink: LineSink,
            ) {
                let mut reader = BufReader::new(reader);
                let mut line = String::new();
                loop {
                    line.clear();
                    match reader.read_line(&mut line).await {
                        Ok(0) | Err(_) => break,
                        Ok(_) => {
                            let trimmed = line.trim_end();
                            if !trimmed.is_empty() {
                                sink.lock()(trimmed);
                            }
                            if capture {
                                acc.lock().push_str(&line);
                            }
                        }
                    }
                }
            }

            // 在 **ctx** 里执行：cwd / env 与真实启动同源（P2a）；分发仍由
            // `crate::common::executor` 统一承担（红线 1）。
            let env_ref: Vec<(&str, &str)> = ctx
                .env
                .iter()
                .map(|(k, v)| (k.as_str(), v.as_str()))
                .collect();
            let opts = SpawnOptions::new(&cmd, &args_ref)
                .with_current_dir_if(Some(ctx.cwd.as_str()))
                .with_env(&env_ref)
                .with_kill_tree();
            let mut child = create_executor(&ctx.target)
                .spawn_with(opts)
                .await
                .map_err(|e| CommandError::Failed(e.to_string()))?;
            drop(child.stdin.take());
            let stdout = child
                .stdout
                .take()
                .ok_or_else(|| "command has no stdout".to_string())?;
            let stderr = child
                .stderr
                .take()
                .ok_or_else(|| "command has no stderr".to_string())?;
            let (wait, kill_fn) = child.into_wait_and_kill();

            let sink: LineSink = Arc::new(parking_lot::Mutex::new(
                on_line.unwrap_or_else(|| Box::new(|_| {})),
            ));
            let out_acc = Arc::new(parking_lot::Mutex::new(String::new()));
            let err_acc = Arc::new(parking_lot::Mutex::new(String::new()));

            let work = {
                let (out, err) = (Arc::clone(&out_acc), Arc::clone(&err_acc));
                let (sink_out, sink_err) = (Arc::clone(&sink), Arc::clone(&sink));
                async move {
                    let (_, _, code) = tokio::try_join!(
                        async {
                            pump(stdout, out, capture, sink_out).await;
                            Ok::<_, String>(())
                        },
                        async {
                            pump(stderr, err, capture, sink_err).await;
                            Ok::<_, String>(())
                        },
                        async { wait.await.map_err(|e| e.to_string()) },
                    )?;
                    Ok::<i32, String>(code)
                }
            };

            let exit_code = match timeout {
                Some(t) => match tokio::time::timeout(t, work).await {
                    Ok(res) => res.map_err(CommandError::Failed)?,
                    Err(_) => {
                        // 超时：按进程组杀（含后代）——包装器脚本拉起的服务进程一并清理。
                        let _ = (kill_fn)().await;
                        return Err(CommandError::TimedOut(format!(
                            "command '{cmd}' timed out after {t:?}"
                        )));
                    }
                },
                None => work.await.map_err(CommandError::Failed)?,
            };

            let (stdout, stderr) = if capture {
                (out_acc.lock().clone(), err_acc.lock().clone())
            } else {
                (String::new(), String::new())
            };
            Ok(CommandRun {
                exit_code,
                stdout,
                stderr,
            })
        })
    })
}

/// Run a command in `ctx` and collect its output, giving up after `timeout`
/// （子进程按**进程组**杀，含其后代，不留孤儿）。
///
/// 动机：`LspSession::new` 用它探测 `<server> --version`，而 jdtls 的 `--version`
/// 会启动完整 OSGi JVM 且并发探测会在 data 目录锁上互相挂死 —— 无超时它会永久
/// 阻塞会话创建。
///
/// **「不带 cwd / env 的探测」在类型层面不可表达**：本入口只接受
/// [`LspExecContext`]（P2a）。
pub(crate) fn probe_command(
    ctx: &LspExecContext,
    cmd: &str,
    args: &[&str],
    timeout: std::time::Duration,
) -> Result<CommandRun, CommandError> {
    run_command_core(ctx, cmd, args, Some(timeout), true, None)
}

/// 流式执行命令：逐行把 stdout/stderr（trim 尾后非空行）转发给 `on_line`，
/// 返回 exit code。日志的累加/节流由调用方负责（安装进度用 `InstallLog`）；
/// 输出**不保留全文**。无超时（安装可能长时间下载）。
///
/// 线程/运行时约定与 [`probe_command`] 完全一致（同一 [`run_command_core`]）。
pub(crate) fn run_command_streaming(
    ctx: &LspExecContext,
    cmd: &str,
    args: &[&str],
    on_line: impl FnMut(&str) + Send + 'static,
) -> Result<i32, CommandError> {
    run_command_core(ctx, cmd, args, None, false, Some(Box::new(on_line))).map(|r| r.exit_code)
}

/// Run `func` on a dedicated OS thread with a fresh Tokio runtime, returning
/// its result via a channel. This avoids "cannot start a runtime from within a
/// runtime" panics when the caller is itself on a Tokio runtime thread (e.g.
/// an async Tauri command).
///
/// 错误类型泛化：调用方自带错误枚举（如 [`CommandError`]），线程接收失败按
/// `From<String>` 折算成同一类型。
pub(crate) fn blocking_thread<F, R, E>(func: F) -> Result<R, E>
where
    F: FnOnce() -> Result<R, E> + Send + 'static,
    R: Send + 'static,
    E: From<String> + Send + 'static,
{
    let (tx, rx) = mpsc::channel();
    std::thread::spawn(move || {
        let _ = tx.send(func());
    });
    rx.recv()
        .map_err(|e| E::from(format!("blocking thread recv error: {e}")))?
}
