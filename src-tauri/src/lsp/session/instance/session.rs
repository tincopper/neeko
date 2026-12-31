//! 会话身份与生命周期操作：结构体、存活 / 快照、请求发送、关闭序列。

use std::collections::{HashMap, HashSet};
use std::sync::{Arc, Mutex};
use std::thread;

use anyhow::{Context, Result};
use lsp_server::{Message, Notification, Request, RequestId};
use serde_json::Value;

use crate::lsp::attempt_diagnostics::AttemptDiagnostics;
use crate::lsp::diag_bus::DiagnosticBus;
use crate::lsp::inflight::InflightRequestTracker;
use crate::lsp::plugin::LspPlugin;
use crate::lsp::session::lifecycle::Lifecycle;
use crate::lsp::session::request::{self, PendingSender};
use crate::lsp::session::status::LspSessionStatus;
use crate::lsp::session::utils::sample_process_memory_mb;
use crate::lsp::transport::LspTransport;
use crate::lsp::types::LspServerInfo;

use super::events::publish_status;
use super::pending::spawn_pending_watchdog;

/// 业务请求的单次等待预算的**通用默认**（插件未声明 `request_timeout_ms` 时）。
///
/// 与前端 `lspRequestTimeoutMs` 的默认同值：两侧对「多久算超时」必须只有一个数字，
/// 否则前端先放弃而后端仍在等（或反之），用户看到的失败原因会对不上。
const DEFAULT_REQUEST_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(15);

/// 单次请求的等待预算：**插件数据是唯一来源**，未声明才回落通用默认。
///
/// 冷启动慢的服务器（jdtls / rust-analyzer 声明 120s）必须能在插件里声明自己的
/// 预算；请求层不得硬编码第二份默认值，也不得按语言名分支（红线 15）。
pub(super) fn request_timeout_for(plugin: &LspPlugin) -> std::time::Duration {
    plugin
        .request_timeout_ms
        .map_or(DEFAULT_REQUEST_TIMEOUT, |ms| {
            std::time::Duration::from_millis(u64::from(ms))
        })
}

pub(crate) struct LspSession {
    /// Language identifier (e.g. "rust").
    pub(crate) language_id: String,
    /// Project filesystem path.
    pub(crate) project_path: String,
    /// Server binary name (e.g. "rust-analyzer").
    pub(crate) server_name: String,
    /// Channel sender for writing LSP messages to the server.
    pub(crate) writer: crossbeam_channel::Sender<Message>,
    /// Pending request ID to response sender map.
    pub(crate) pending: Arc<Mutex<HashMap<RequestId, PendingSender>>>,
    /// Latest in-flight request per single-flight method (hover/definition/…).
    pub(crate) inflight: Arc<Mutex<InflightRequestTracker>>,
    /// Reader thread handle for processing server responses.
    pub(crate) reader: Option<thread::JoinHandle<Result<()>>>,
    /// 发出 `exit` 后等进程自行退出的宽限（来自插件 `tuning.shutdown_grace_ms`）。
    ///
    /// 落到会话上而不是关闭时回查插件表：关闭路径只读会话（插件表可能已被卸载），
    /// 且宽限只能有**一个**事实来源（红线 15：语言差异落数据）。
    pub(crate) shutdown_grace: std::time::Duration,
    /// 业务请求的单次等待预算（来自插件 `request_timeout_ms`）。
    ///
    /// 落到会话上而不是请求时回查插件表：请求层只拿到「会话的克隆配料」，
    /// 且预算只能有**一个**事实来源（见 [`request_timeout_for`]）。
    pub(crate) request_timeout: std::time::Duration,
    /// Cached server capabilities from the initialize handshake.
    pub(crate) server_capabilities: Value,
    /// Child process handle for lifecycle management (kill on close).
    pub(crate) child: Option<crate::lsp::process::LspProcess>,
    /// OS / remote process id for memory sampling (when available).
    pub(crate) process_pid: Option<u32>,
    /// Version metadata parsed from `--version` at spawn (memory filled on demand).
    pub(crate) server_info: LspServerInfo,
    /// Transport for emitting session lifecycle events to the frontend.
    pub(crate) transport: Arc<dyn LspTransport>,
    /// 在途 progress token 集合（`$/progress` 的 begin→end 生命周期）。
    ///
    /// 供"该项目+语言是否仍在导入/索引"的查询使用 —— Java debug 能力探测的
    /// `Warming` 判据依赖它（design §2.4）：`classpath` 空 **且** 有在途进度才
    /// 是"稍后可成"，无进度则属真损坏工程，必须直接报错。
    pub(crate) in_flight_progress: Arc<Mutex<HashSet<String>>>,
    /// 会话生命周期的唯一真相（相位 + 终态判定）。
    ///
    /// reader 线程（进程退出）与关闭路径（Neeko 主动关闭）都是**写者**；
    /// 快照 / 存活判定 / 事件发射都是**读者**。共享 Arc 供 reader 线程与 close
    /// 路径并发读写，`Lifecycle` 内部以原子相位保证终态不可复活。
    pub(crate) lifecycle: Arc<Lifecycle>,
}

/// 会话装配的横切依赖（进程 / 事件 / 证据）：与「会话身份」参数分开传，
/// 避免 `new` 参数表膨胀（clippy too_many_arguments），也让装配端口只组装一次。
pub(crate) struct SessionPlumbing {
    pub(crate) app_handle: tauri::AppHandle,
    pub(crate) diag_bus: Arc<DiagnosticBus>,
    pub(crate) transport: Arc<dyn LspTransport>,
    /// 本次尝试的键控诊断句柄（写只走句柄；证据宿主是身份键，不随会话存活变化）。
    pub(crate) diagnostics: Arc<AttemptDiagnostics>,
    /// 该会话的生效设置（三层合并结果）。`workspace/configuration` 的唯一数据源。
    pub(crate) settings: crate::lsp::settings_model::SettingsModel,
}

impl LspSession {
    /// Whether the session can still serve requests.
    ///
    /// 单一真相：判据取自 `lifecycle`（reader 线程退出时会写下崩溃相位），不再二次
    /// 轮询 `JoinHandle::is_finished()` —— 后者无法区分「优雅关闭」与「进程崩溃」，
    /// 且与事件发射各持一套判据。无 reader 的桩会话（测试夹具）不算存活。
    pub(crate) fn is_alive(&self) -> bool {
        self.reader.is_some() && !self.lifecycle.is_terminal()
    }

    /// Send a raw LSP notification to the server.
    pub(crate) fn send_notification_raw(&self, method: &str, params: Value) -> Result<()> {
        let notif = Notification::new(method.to_string(), params);
        self.writer
            .send(Message::Notification(notif))
            .with_context(|| format!("Failed to send LSP notification: {}", method))
    }

    /// Send a graceful shutdown request and wait for the response — **bounded**.
    ///
    /// `shutdown` 是 LSP **request**：服务器响应后客户端才允许发 `exit` 通知。
    /// 等待必须有界 —— `spawn_blocking` 线程不是无界资源，服务器沉默时不许永久阻塞。
    ///
    /// 超时机制复用 pending 表（与 [`drain_pending`] 同一不变量）：看门狗到期摘掉该
    /// id 的发送端 → `blocking_recv` 立即以「无响应」失败。响应先到时，看门狗在下一轮
    /// 轮询发现条目已不在便自行退出（最多多活一个轮询间隔）。
    pub(crate) fn send_shutdown_request_bounded(
        &self,
        timeout: std::time::Duration,
    ) -> Result<Message> {
        let (tx, rx) = tokio::sync::oneshot::channel::<Message>();
        // 与业务请求共用唯一 allocator（硬编码 `1000` 会被业务自增绕回撞上）。
        let req_id = request::next_request_id();
        request::register_pending(&self.pending, &req_id, tx)
            .map_err(|e| anyhow::anyhow!("LSP shutdown: {e}"))?;

        let req = Request::new(
            req_id.clone(),
            "shutdown".to_string(),
            serde_json::json!({}),
        );
        if let Err(e) = self.writer.send(Message::Request(req)) {
            // 发不出去就别把发送端留在表里（否则 pending 泄漏）
            if let Ok(mut map) = self.pending.lock() {
                map.remove(&req_id);
            }
            return Err(anyhow::anyhow!("Failed to send shutdown request: {e}"));
        }

        if let Err(e) = spawn_pending_watchdog(
            &self.pending,
            req_id.clone(),
            timeout,
            "lsp-shutdown-watchdog",
        ) {
            // 没看门狗就只能无界等 —— 宁可失败也不退回到无界等待
            if let Ok(mut map) = self.pending.lock() {
                map.remove(&req_id);
            }
            return Err(anyhow::anyhow!("Failed to spawn shutdown watchdog: {e}"));
        }

        let response = rx
            .blocking_recv()
            .context("LSP shutdown: no response received");
        if let Ok(mut map) = self.pending.lock() {
            map.remove(&req_id);
        }
        response
    }

    /// Kill the child process and wait for it to exit.
    pub(crate) fn kill_child(&mut self) {
        if let Some(mut child) = self.child.take() {
            child.kill();
        }
    }

    /// 推进生命周期相位并发布对应事件。
    ///
    /// 状态与事件**同源同入口**：不允许只改相位不发事件，或反之 —— 两者失配正是
    /// "状态栏显示与快照不一致"的成因（相位是唯一真相，事件是它的投影）。
    pub(super) fn publish(
        &self,
        status: LspSessionStatus,
        message: Option<&str>,
        progress_pct: Option<u32>,
    ) {
        publish_status(
            &self.lifecycle,
            self.transport.as_ref(),
            &self.project_path,
            &self.language_id,
            status,
            message,
            progress_pct,
        );
    }

    /// 关闭会话并**宣告结束**（用户停止 / 项目停用）。
    ///
    /// 顺序不可交换：终态必须先于 reader 线程察觉连接断开，否则 reader 退出会被
    /// 判成崩溃（"关闭后闪错误"）。幂等由状态机保证（重复关闭不再发事件）。
    pub(crate) fn close(&self) -> bool {
        self.close_with_notice(true)
    }

    /// 关闭会话但**不宣告结束**（重启前的替换）。
    ///
    /// 相位仍必须落终态（reader 退出据此静默），但 `stopped` 事件被刻意不发：
    /// 重启是替换而非结束，宣告终态只会让状态栏 chip 闪断。语义细节见
    /// `LspManager::close_session_for_restart`。
    pub(crate) fn close_silently(&self) -> bool {
        self.close_with_notice(false)
    }

    /// 落终态；`announce` 决定是否把终态投影成 `stopped` 事件。
    fn close_with_notice(&self, announce: bool) -> bool {
        if !self.lifecycle.close() {
            return false;
        }
        if announce {
            self.publish(LspSessionStatus::Stopped, None, None);
        }
        true
    }

    /// Snapshot server metadata; refreshes RSS when a process pid is known.
    pub(crate) fn snapshot_server_info(&self) -> LspServerInfo {
        let mut info = self.server_info.clone();
        info.memory_mb = self
            .process_pid
            .and_then(sample_process_memory_mb)
            .unwrap_or(0.0);
        info
    }

    /// Create a session info snapshot for the status bar.
    ///
    /// 直接读生命周期相位（唯一真相）：崩溃会话不得快照为 ready —— 否则前端
    /// `LspSubscriptionBridge` 的项目切换初始同步会把事件驱动的 error 状态冲回
    /// 绿点（design.md M2：进程退出 → 可见错误 + 重试）。
    pub(crate) fn snapshot(&self) -> crate::lsp::types::LspSessionInfo {
        use crate::lsp::types::LspSessionInfo;
        let status = self.lifecycle.status(&self.server_name);
        LspSessionInfo {
            language_id: self.language_id.clone(),
            project_path: self.project_path.clone(),
            server_name: self.server_name.clone(),
            status: status.as_str().to_string(),
            status_message: match &status {
                LspSessionStatus::Error(msg) => Some(msg.clone()),
                _ => None,
            },
            progress_pct: None,
        }
    }
}
