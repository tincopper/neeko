//! DAP 会话核心：会话状态、事件分发与终态粘滞状态机。

use std::sync::atomic::{AtomicBool, AtomicI64};
use std::sync::{Arc, Weak};
use std::time::Duration;

use serde_json::{json, Value};
use tokio::sync::{oneshot, Mutex};

use super::super::client::{DapClient, DapEventHandler};
use super::super::events::DapEventSink;
use super::super::types::{AdapterKind, DapEventPayload, DapSessionInfo, SessionStatus};
use crate::common::executor::factory::ExecTarget;
use crate::common::executor::ProcessGuard;
use crate::AppError;

pub(super) static NEXT_SESSION: AtomicI64 = AtomicI64::new(1);

/// 会话身份：项目 id 与执行单元根（adapter workspace / IPC `projectPath`）。
///
/// 收进结构体避免 `start_with` 参数持续膨胀（clippy `too_many_arguments`），
/// 也让「一次会话属于哪个项目/单元」在调用点显式化。
pub(crate) struct SessionScope {
    pub(crate) project_id: String,
    pub(crate) project_path: String,
}

/// A DAP debug session bound to a single adapter process.
pub struct DapSession {
    /// Unique session identifier.
    pub session_id: String,
    /// Project this session belongs to.
    pub project_id: String,
    /// Filesystem path of the project.
    pub project_path: String,
    /// Name of the launch configuration used.
    pub config_name: String,
    pub(super) status: Mutex<SessionStatus>,
    pub(super) status_message: Mutex<Option<String>>,
    pub(super) last_thread_id: Mutex<i64>,
    pub(super) client: Arc<DapClient>,
    pub(super) kill: Mutex<Option<ProcessGuard>>,
    pub(super) stopped_waiters: Mutex<Vec<oneshot::Sender<()>>>,
    pub(super) terminated_emitted: AtomicBool,
    /// 事件投递端口（`AppHandle` 只在 `events::TauriEventSink` 内出现，
    /// 本类型不依赖 Tauri 运行时 ⇒ 可在 `#[cfg(test)]` 注入记录器）。
    pub(super) sink: Arc<dyn DapEventSink>,
    /// 会话所属适配器族 —— 决定收尾时要做的**适配器专属**清理（目前只有 Delve 会留下
    /// `__debug_bin*` / `debug.test` 之类产物，见 [`super::super::cleanup`]）。
    /// 同时是断点源路径等**语言专属**翻译的路由键（见 `LanguageBackend`）：manager 据此
    /// 反查编排后端，不在各调用点硬编码语言名。
    pub(super) kind: AdapterKind,
    /// 创建会话时解析出的执行环境；实时断点翻译必须复用它，不能按 project 根猜测。
    pub(super) execution_target: ExecTarget,
}

/// Bridges DAP client events to session methods via `Weak` (breaks init cycle).
pub(super) struct SessionHandler(pub(super) Weak<DapSession>);

impl SessionHandler {
    /// Try to upgrade the weak reference to the parent session.
    fn upgrade(&self) -> Option<Arc<DapSession>> {
        self.0.upgrade()
    }
}

impl DapEventHandler for SessionHandler {
    fn on_initialized(&self) {}

    fn on_stopped(&self, body: Value) {
        if let Some(s) = self.upgrade() {
            tokio::spawn(async move { s.handle_stopped(body).await });
        }
    }

    fn on_continued(&self, body: Value) {
        if let Some(s) = self.upgrade() {
            tokio::spawn(async move { s.handle_continued(body).await });
        }
    }

    fn on_terminated(&self, body: Value) {
        if let Some(s) = self.upgrade() {
            tokio::spawn(async move {
                s.finish_terminated(None, body).await;
            });
        }
    }

    fn on_output(&self, body: Value) {
        if let Some(s) = self.upgrade() {
            tokio::spawn(async move { s.emit_event("output", body) });
        }
    }

    fn on_other_event(&self, event: &str, body: Value) {
        log::debug!("[DAP] event {event}: {body}");
    }
}

impl DapSession {
    async fn handle_stopped(&self, body: Value) {
        if let Some(tid) = body.get("threadId").and_then(|t| t.as_i64()) {
            *self.last_thread_id.lock().await = tid;
        }
        // 终态粘滞：已 terminated 后迟到的 stopped 事件不得改写状态或再广播 stopped。
        if !self.set_status(SessionStatus::Stopped, None).await {
            return;
        }
        self.emit_event("stopped", body);
        let waiters = std::mem::take(&mut *self.stopped_waiters.lock().await);
        for tx in waiters {
            let _ = tx.send(());
        }
    }

    async fn handle_continued(&self, body: Value) {
        // 终态粘滞：已 terminated 后迟到的 continued 不得把 UI 写回 Running。
        if !self.set_status(SessionStatus::Running, None).await {
            return;
        }
        self.emit_event("continued", body);
    }

    pub(super) async fn wait_for_stopped(&self, timeout: Duration) -> Result<(), AppError> {
        if *self.status.lock().await == SessionStatus::Stopped {
            return Ok(());
        }
        let (tx, rx) = oneshot::channel();
        self.stopped_waiters.lock().await.push(tx);
        if *self.status.lock().await == SessionStatus::Stopped {
            return Ok(());
        }
        match tokio::time::timeout(timeout, rx).await {
            Ok(Ok(())) => Ok(()),
            Ok(Err(_)) => {
                if *self.status.lock().await == SessionStatus::Stopped {
                    Ok(())
                } else {
                    Err(AppError::Dap("stopped wait canceled".into()))
                }
            }
            Err(_) => {
                if *self.status.lock().await == SessionStatus::Stopped {
                    Ok(())
                } else {
                    Err(AppError::Dap("Timed out waiting for stopped event".into()))
                }
            }
        }
    }

    /// 会话的适配器族（`start_with` 建会话时由 launch `type` 经 registry 派生）。
    /// 语言专属逻辑的路由键——调用方据此反查 `LanguageBackend`，不在各处硬编码语言名。
    #[must_use]
    pub const fn kind(&self) -> AdapterKind {
        self.kind
    }

    /// Return the execution environment captured when this session was created.
    #[must_use]
    pub const fn execution_target(&self) -> &ExecTarget {
        &self.execution_target
    }

    /// Whether this session has not reached its terminal state.
    pub async fn is_live(&self) -> bool {
        *self.status.lock().await != SessionStatus::Terminated
    }

    /// 会话当前是否停在断点/异常上（`stopped`）。
    ///
    /// 供授权判定使用：**直接比枚举**，不经 `DapSessionInfo.status`（线上字符串）
    /// 往返 —— 后者一旦拼写漂移就会静默变成"永不授权"，症状只是"库源码打不开"。
    pub async fn is_stopped(&self) -> bool {
        *self.status.lock().await == SessionStatus::Stopped
    }

    /// Get a snapshot of the current session state for the frontend.
    pub async fn info(&self) -> DapSessionInfo {
        DapSessionInfo {
            session_id: self.session_id.clone(),
            project_id: self.project_id.clone(),
            project_path: self.project_path.clone(),
            config_name: self.config_name.clone(),
            status: self.status.lock().await.as_str().to_string(),
            status_message: self.status_message.lock().await.clone(),
        }
    }

    /// 写入状态并广播快照。返回 `true` = 已应用。
    ///
    /// **终态粘滞**：一旦进入 `Terminated`，任何非终态写入都被拒绝（返回 `false`，
    /// 不广播）。快速退出的测试进程会在握手收尾前发来 `exited`/`terminated`——
    /// 若允许握手尾部或无序事件把状态写回 `Running`，`terminated_emitted` 已置位，
    /// 不会再有第二次终止事件，UI 就永远停在 Running。
    pub(super) async fn set_status(&self, status: SessionStatus, message: Option<String>) -> bool {
        {
            let mut current = self.status.lock().await;
            if *current == SessionStatus::Terminated && status != SessionStatus::Terminated {
                return false;
            }
            *current = status;
        }
        *self.status_message.lock().await = message;
        self.sink.session_status(self.info().await);
        true
    }

    /// Forward an external source's line (e.g. a build note) as a
    /// DAP `output` event. Body shape matches the adapter proc_out fan-in
    /// (`{ category, output }`), so the frontend renders it identically.
    ///
    /// 同步：事件投递本身没有异步工作（见 [`Self::emit_event`]），保持 `async` 只会让
    /// 调用方（输出泵等）被迫异步化，而泵需要**同步**回调才能脱离会话被单测。
    pub(crate) fn emit_output(&self, category: &str, line: &str) {
        self.emit_event(
            "output",
            json!({
                "category": category,
                "output": format!("{line}\n"),
            }),
        );
    }

    /// 向前端投递一个 DAP 事件。
    ///
    /// 同步：端口实现（`TauriEventSink`）内部的 `AppHandle::emit` 是同步调用，
    /// 函数体内**没有任何 `.await`** —— 因此不声明 `async`（假异步会传染给所有调用方）。
    pub(super) fn emit_event(&self, kind: &str, body: Value) {
        self.sink.debug_event(DapEventPayload {
            session_id: self.session_id.clone(),
            project_id: self.project_id.clone(),
            kind: kind.to_string(),
            body,
        });
    }
}
