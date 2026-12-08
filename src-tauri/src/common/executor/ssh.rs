//! SSH remote command executor.
//!
//! Runs commands on a remote host via SSH using `russh`. Provides streaming
//! I/O via a background task that bridges `russh::Channel` events to
//! `tokio::mpsc` channels, exposing the same [`CommandExecutor`] interface
//! used by local and WSL executors.
//!
//! # Architecture
//!
//! A single `tokio::spawn` background task owns the `russh::Channel` and runs a
//! `loop { tokio::select! }` that drives two directions concurrently:
//!
//! * **stdin → remote**: reads from an `mpsc` channel, calls `channel.data()`.
//! * **remote → stdout/stderr**: calls `channel.wait()`, fans out `Data` to
//!   stdout and `ExtendedData` to stderr via separate `mpsc` channels.

use std::pin::Pin;
use std::sync::Arc;
use std::task::{Context, Poll};

use async_trait::async_trait;
use futures::FutureExt;
use russh::{Channel, ChannelMsg};
use tokio::io::{AsyncRead, AsyncWrite, ReadBuf};
use tokio::sync::mpsc::{self, UnboundedSender};

use russh::client;
use russh::client::Handle;

use super::{
    BoxAsyncRead, BoxAsyncWrite, CommandExecutor, ExecChild, ExecError, KillFuture, ScriptOptions,
    SpawnOptions,
};
use crate::common::connection::types::AuthMethod;
use crate::common::executor::ssh_auth;
use crate::common::executor::ssh_auth::Client;

/// Receiver type for collecting stdout/stderr data from an SSH channel.
type StdioReceiver = mpsc::Receiver<Vec<u8>>;

// ── RusshReadAdapter ────────────────────────────────────────────────

struct RusshReadAdapter {
    receiver: StdioReceiver,
    buffer: Vec<u8>,
    cursor: usize,
}

impl AsyncRead for RusshReadAdapter {
    fn poll_read(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &mut ReadBuf<'_>,
    ) -> Poll<std::io::Result<()>> {
        if self.cursor < self.buffer.len() {
            let n = std::cmp::min(self.buffer.len() - self.cursor, buf.remaining());
            buf.put_slice(&self.buffer[self.cursor..self.cursor + n]);
            self.cursor += n;
            return Poll::Ready(Ok(()));
        }
        match self.receiver.poll_recv(cx) {
            Poll::Ready(Some(data)) => {
                if data.is_empty() {
                    return Poll::Ready(Ok(()));
                }
                self.buffer = data;
                self.cursor = 0;
                let n = std::cmp::min(self.buffer.len(), buf.remaining());
                buf.put_slice(&self.buffer[0..n]);
                self.cursor = n;
                Poll::Ready(Ok(()))
            }
            Poll::Ready(None) => Poll::Ready(Ok(())),
            Poll::Pending => Poll::Pending,
        }
    }
}

// ── RusshWriteAdapter ───────────────────────────────────────────────

struct RusshWriteAdapter {
    sender: UnboundedSender<Vec<u8>>,
}

impl AsyncWrite for RusshWriteAdapter {
    fn poll_write(
        self: Pin<&mut Self>,
        _cx: &mut Context<'_>,
        buf: &[u8],
    ) -> Poll<std::io::Result<usize>> {
        if self.sender.send(buf.to_vec()).is_ok() {
            Poll::Ready(Ok(buf.len()))
        } else {
            Poll::Ready(Err(std::io::ErrorKind::BrokenPipe.into()))
        }
    }

    fn poll_flush(self: Pin<&mut Self>, _cx: &mut Context<'_>) -> Poll<std::io::Result<()>> {
        Poll::Ready(Ok(()))
    }

    fn poll_shutdown(self: Pin<&mut Self>, _cx: &mut Context<'_>) -> Poll<std::io::Result<()>> {
        Poll::Ready(Ok(()))
    }
}

// ── SshExecutor ─────────────────────────────────────────────────────

/// SSH remote command executor using the `russh` library.
pub struct SshExecutor {
    /// Remote host address.
    pub host: String,
    /// SSH port (default 22).
    pub port: u16,
    /// Remote username.
    pub username: String,
    /// Authentication method (password, key file, or key with passphrase).
    pub auth: AuthMethod,
}

impl SshExecutor {
    /// Create a new `SshExecutor` for the given remote host and authentication.
    pub fn new(host: &str, port: u16, username: &str, auth: AuthMethod) -> Self {
        Self {
            host: host.to_string(),
            port,
            username: username.to_string(),
            auth,
        }
    }

    /// Open a channel and run `bash -lc <body>` on the remote host.
    ///
    /// argv / script 两种形态的唯一差异是 `body` 的内容（前缀渲染见
    /// [`super::login_script`]），channel / 采集 / pid / kill 生命周期完全同构。
    async fn spawn_login_script(
        &self,
        body: String,
        kill_tree: bool,
    ) -> Result<ExecChild, ExecError> {
        use crate::common::utils::command::local::quote_shell_arg;

        let handle = Arc::new(tokio::sync::Mutex::new(
            ssh_auth::connect_and_authenticate(&self.host, self.port, &self.username, &self.auth)
                .await
                .map_err(|e| ExecError::Ssh(e.to_string()))?,
        ));

        let mut channel = {
            let guard = handle.lock().await;
            guard
                .channel_open_session()
                .await
                .map_err(|e| ExecError::Ssh(format!("channel_open_session: {e}")))?
        };

        // Login shell so remote profile PATH applies (nvm/fnm/cargo, …).
        // First line prints remote PID for kill support; then run the body.
        let script = format!("echo $$; {body}");
        let full_cmd = format!("bash -lc {}", quote_shell_arg(&script));

        channel
            .exec(true, full_cmd.as_str())
            .await
            .map_err(|e| ExecError::Ssh(format!("exec: {e}")))?;

        let (stdin_tx, stdin_rx) = mpsc::unbounded_channel::<Vec<u8>>();
        let (stdout_tx, stdout_rx) = mpsc::channel::<Vec<u8>>(64);
        let (stderr_tx, stderr_rx) = mpsc::channel::<Vec<u8>>(64);
        let (exit_tx, exit_rx) = tokio::sync::watch::channel::<Option<u32>>(None);

        let (remote_pid, _pid_overflow) = read_pid(&mut channel, stdout_tx.clone()).await?;

        tokio::spawn(bridge_loop(
            channel, stdin_rx, stdout_tx, stderr_tx, exit_tx,
        ));

        let stdin: BoxAsyncWrite = Box::pin(RusshWriteAdapter { sender: stdin_tx });
        let stdout: BoxAsyncRead = Box::pin(RusshReadAdapter::new(stdout_rx));
        let stderr: BoxAsyncRead = Box::pin(RusshReadAdapter::new(stderr_rx));
        let wait = wait_from_watch(exit_rx, Arc::clone(&handle));
        // 远端 pid 与本地 pid 无关：kill 动作在**远端**执行（新通道 `kill -9`），
        // 由 cancel 与退出收敛共用同一个动作。
        let kill = kill_for(Arc::clone(&handle), remote_pid, kill_tree);

        Ok(ExecChild::new_with_pid(
            Some(stdin),
            Some(stdout),
            Some(stderr),
            wait,
            kill,
            Some(remote_pid),
            kill_tree,
        ))
    }
}

#[async_trait]
impl CommandExecutor for SshExecutor {
    async fn spawn_with(&self, opts: SpawnOptions<'_>) -> Result<ExecChild, ExecError> {
        let body = super::login_script::render_argv_script(
            opts.env,
            opts.current_dir,
            opts.cmd,
            opts.args,
        );
        self.spawn_login_script(body, opts.kill_tree).await
    }

    async fn spawn_script(&self, opts: ScriptOptions<'_>) -> Result<ExecChild, ExecError> {
        let body = super::login_script::render_script(opts.env, opts.current_dir, opts.script);
        self.spawn_login_script(body, opts.kill_tree).await
    }
}

// ── Helpers ─────────────────────────────────────────────────────────

impl RusshReadAdapter {
    const fn new(receiver: StdioReceiver) -> Self {
        Self {
            receiver,
            buffer: Vec::new(),
            cursor: 0,
        }
    }
}

async fn read_pid(
    channel: &mut Channel<client::Msg>,
    stdout_tx: mpsc::Sender<Vec<u8>>,
) -> Result<(u32, Vec<u8>), ExecError> {
    let mut pid_buf = Vec::new();
    loop {
        match channel.wait().await {
            Some(ChannelMsg::Data { data }) => {
                pid_buf.extend_from_slice(&data);
                if let Some(pos) = pid_buf.iter().position(|&b| b == b'\n') {
                    // PID 是换行符前的全部字节
                    let pid_bytes = &pid_buf[..pos];
                    let pid_str = String::from_utf8_lossy(pid_bytes).trim().to_string();
                    let pid: u32 = pid_str.parse().map_err(|_| {
                        ExecError::Ssh(format!("Failed to parse remote PID: '{pid_str}'"))
                    })?;

                    // 换行符后的字节是命令的首段 stdout
                    let overflow = pid_buf[(pos + 1)..].to_vec();
                    if !overflow.is_empty() {
                        let _ = stdout_tx.send(overflow.clone()).await;
                    }
                    return Ok((pid, overflow));
                }
            }
            Some(ChannelMsg::Eof) | None => {
                return Err(ExecError::Ssh(
                    "Channel closed before PID could be read".to_string(),
                ));
            }
            _ => {}
        }
    }
}

/// 一次 channel 调用的结束判据。
///
/// `exit-status` 与 `Eof` 的**到达顺序不保证**（RFC 4254 §6.10）。实测 OpenSSH 对
/// **无 stdout 输出**的命令（`true` / `test -e` / `sh -c`）先发 EOF：
///
/// ```text
/// 旧实现「见到 Eof 就 break」⇒ 在退出状态到达前丢掉通道 ⇒ exit_tx 无值即 drop
/// ⇒ wait_from_watch 只能报 Killed ⇒ is_git_repo_remote（test -e）恒 false
/// ⇒ 远端项目的 status / git info 一律被判「not a git repository」。
/// ```
///
/// 两半都到齐才算结束；`Close` / `None` 另行直接结束（对端断开没有退出状态可言）。
#[derive(Default)]
struct ChannelLifetime {
    eof_seen: bool,
    exit_seen: bool,
}

impl ChannelLifetime {
    /// @returns `true` = 这次调用可以结束了。
    const fn on_exit_status(&mut self) -> bool {
        self.exit_seen = true;
        self.eof_seen
    }

    /// @returns `true` = 这次调用可以结束了。
    const fn on_eof(&mut self) -> bool {
        self.eof_seen = true;
        self.exit_seen
    }
}

async fn bridge_loop(
    mut channel: Channel<client::Msg>,
    mut stdin_rx: mpsc::UnboundedReceiver<Vec<u8>>,
    stdout_tx: mpsc::Sender<Vec<u8>>,
    stderr_tx: mpsc::Sender<Vec<u8>>,
    exit_tx: tokio::sync::watch::Sender<Option<u32>>,
) {
    let mut eof_sent = false;
    // 退出状态与 EOF 的**到达顺序不保证**（RFC 4254 §6.10：`exit-status` may be sent
    // before or after the channel EOF）。实测 OpenSSH 对**无 stdout 输出**的命令
    // （`true` / `test -e` / `sh -c`）先发 EOF，于是「见到 Eof 就 break」会在退出状态
    // 到达前丢掉通道 ⇒ `exit_tx` 无值即 drop ⇒ `wait_from_watch` 只能报 `Killed`。
    // 症状：`is_git_repo_remote`（`test -e <path>/.git`）恒 false，远端项目的 status
    // 与 git info 全被判「not a git repository」，而 `git rev-parse`（有输出）正常。
    let mut lifetime = ChannelLifetime::default();
    loop {
        tokio::select! {
            data = stdin_rx.recv(), if !eof_sent => {
                match data {
                    Some(bytes) => {
                        if channel.data(&bytes[..]).await.is_err() {
                            break;
                        }
                    }
                    None => {
                        let _ = channel.eof().await;
                        eof_sent = true;
                        // 继续循环以接收远端输出和退出状态
                    }
                }
            }
            event = channel.wait() => {
                match event {
                    Some(ChannelMsg::Data { data }) => {
                        let _ = stdout_tx.send(data.to_vec()).await;
                    }
                    Some(ChannelMsg::ExtendedData { data, .. }) => {
                        let _ = stderr_tx.send(data.to_vec()).await;
                    }
                    Some(ChannelMsg::ExitStatus { exit_status }) => {
                        let _ = exit_tx.send(Some(exit_status));
                        if lifetime.on_exit_status() {
                            break;
                        }
                    }
                    Some(ChannelMsg::Eof) => {
                        if lifetime.on_eof() {
                            break;
                        }
                    }
                    Some(ChannelMsg::Close) | None => break,
                    _ => {}
                }
            }
        }
    }
}

async fn wait_from_watch(
    mut rx: tokio::sync::watch::Receiver<Option<u32>>,
    handle: Arc<tokio::sync::Mutex<Handle<Client>>>,
) -> Result<i32, ExecError> {
    loop {
        if rx.changed().await.is_err() {
            return Err(ExecError::Killed);
        }
        // 先把值拷出来：`rx.borrow()` 的 `Ref` 若活到 await 之后会跨 await 持有借用。
        let code = *rx.borrow();
        if let Some(code) = code {
            // 命令已结束 ⇒ 这条**一次性**连接没有后续用途，必须显式断开。
            //
            // 只 drop `Handle` 不够：russh 不会替我们发 `SSH_MSG_DISCONNECT`，服务端的
            // session 会一直挂着。实测每条命令泄漏**一个** guest logind session
            // （48 → 53，五次调用）；累积到几十个后 sshd 直接拒绝新连接
            // （`kex_exchange_identification: Connection closed by remote host`），
            // 表现为「远程项目用一会儿就整台机器连不上」。
            let guard = handle.lock().await;
            let _ = guard
                .disconnect(russh::Disconnect::ByApplication, "", "")
                .await;
            drop(guard);
            return Ok(i32::try_from(code).unwrap_or(i32::MAX));
        }
    }
}

/// 远端终止：`kill_tree` 时先按**进程组**杀（sshd 为每个会话 `setsid`，故会话内
/// 命令与其后代同组），组不存在再回退直接杀该 pid —— 一条命令覆盖两种语义。
fn kill_for(
    handle: Arc<tokio::sync::Mutex<Handle<Client>>>,
    pid: u32,
    kill_tree: bool,
) -> impl Fn() -> KillFuture + Send + Sync + 'static {
    move || {
        let handle = Arc::clone(&handle);
        async move {
            let guard = handle.lock().await;
            let kc = guard
                .channel_open_session()
                .await
                .map_err(|e| ExecError::Ssh(format!("kill channel: {e}")))?;
            drop(guard);
            let kill_cmd = if kill_tree {
                format!("kill -9 -{pid} 2>/dev/null || kill -9 {pid} 2>/dev/null || true")
            } else {
                format!("kill -9 {pid} 2>/dev/null || true")
            };
            kc.exec(true, kill_cmd.as_bytes())
                .await
                .map_err(|e| ExecError::Ssh(format!("kill exec: {e}")))?;
            let _ = kc.close().await;
            Ok(())
        }
        .boxed()
    }
}

#[cfg(test)]
mod tests {
    use super::ChannelLifetime;

    /// OpenSSH 对**无 stdout 输出**的命令先发 EOF（RFC 4254 §6.10 允许两种顺序）。
    ///
    /// 旧实现在 EOF 处直接 break ⇒ 退出状态永远采不到 ⇒ `wait_from_watch` 报 `Killed`
    /// ⇒ `is_git_repo_remote`（`test -e <path>/.git`）恒 false ⇒ 远端项目的 status 与
    /// git info 一律被判「not a git repository」，而 `git rev-parse`（有输出）正常。
    #[test]
    fn eof_before_exit_status_does_not_end_the_call() {
        let mut lifetime = ChannelLifetime::default();
        assert!(!lifetime.on_eof(), "只有 EOF 时不得结束（退出状态还没到）");
        assert!(lifetime.on_exit_status(), "退出状态到达后才可以结束");
    }

    /// 另一种顺序（先退出状态、后 EOF）同样必须两半都到齐。
    #[test]
    fn exit_status_before_eof_does_not_end_the_call() {
        let mut lifetime = ChannelLifetime::default();
        assert!(
            !lifetime.on_exit_status(),
            "只有退出状态时不得结束（EOF 还没到）"
        );
        assert!(lifetime.on_eof(), "EOF 到达后才可以结束");
    }
}
