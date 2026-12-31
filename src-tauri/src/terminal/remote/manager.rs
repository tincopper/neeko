//! SSH 远程终端会话管理器：句柄登记表、生命周期（resize / close）、drain 查询与日志原语。

use crate::common::terminal::types::TerminalSession;
use anyhow::Result;
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use tauri::{EventId, Listener};
use tokio::sync::mpsc;

/// Internal handle for an active SSH terminal session.
pub(super) struct SSHHandle {
    /// Sender for forwarding user input to the IO task (dropped to signal exit).
    #[allow(dead_code)]
    pub(super) input_tx: mpsc::UnboundedSender<Vec<u8>>,
    /// Sender for PTY resize requests (cols, rows).
    pub(super) resize_tx: mpsc::UnboundedSender<(u32, u32)>,
    /// Event listener ID for terminal input events.
    pub(super) input_listener_id: EventId,
    /// Tauri app handle used for event emission.
    pub(super) app_handle: tauri::AppHandle,
}

/// Manages SSH terminal sessions, including creation, I/O, and lifecycle.
#[derive(Clone)]
pub struct RemoteTerminalManager {
    /// All active terminal sessions indexed by session ID.
    pub(super) sessions: Arc<Mutex<HashMap<String, TerminalSession>>>,
    /// Internal SSH handles indexed by session ID.
    pub(super) ssh_handles: Arc<Mutex<HashMap<String, SSHHandle>>>,
    /// Bounded output queues (credit-pull protocol), keyed by session ID.
    pub(super) drains: crate::common::terminal::drain::SessionDrainMap,
}

impl Default for RemoteTerminalManager {
    fn default() -> Self {
        Self::new()
    }
}

impl RemoteTerminalManager {
    /// Create a new empty `RemoteTerminalManager`.
    #[must_use]
    pub fn new() -> Self {
        Self {
            sessions: Arc::new(Mutex::new(HashMap::new())),
            ssh_handles: Arc::new(Mutex::new(HashMap::new())),
            drains: crate::common::terminal::drain::new_drain_map(),
        }
    }
}

impl RemoteTerminalManager {
    /// Resize the PTY of an active SSH terminal session.
    pub fn resize_session(&self, session_id: &str, cols: u16, rows: u16) -> Result<()> {
        // 只在临界区内克隆 sender，守卫在此作用域末释放，send 与 log 在锁外。
        let resize_tx = {
            let handles =
                crate::common::terminal::locks::lock_warn(&self.ssh_handles, "ssh_handles");
            handles
                .get(session_id)
                .map(|handle| handle.resize_tx.clone())
        };
        if let Some(resize_tx) = resize_tx {
            let _ = resize_tx.send((u32::from(cols), u32::from(rows)));
            log_info(&format!(
                "[SSH] Resize {}x{} sent to session {}",
                cols,
                rows,
                &session_id[..8]
            ));
        }
        Ok(())
    }

    /// Close all active SSH terminal sessions.
    pub fn close_all_sessions(&self) {
        log_info("[SSH] Closing all sessions...");
        let ids = crate::common::terminal::drain::session_ids(&self.drains);
        for id in ids {
            self.close_session(&id);
        }
        log_info("[SSH] All sessions closed");
    }

    /// Close a single SSH terminal session by ID.
    pub fn close_session(&self, session_id: &str) {
        log_info(&format!(
            "[SSH] Closing session {}",
            &session_id[..8.min(session_id.len())]
        ));
        crate::common::terminal::locks::lock_warn(&self.sessions, "sessions").remove(session_id);

        if let Some(handle) =
            crate::common::terminal::locks::lock_warn(&self.ssh_handles, "ssh_handles")
                .remove(session_id)
        {
            // 注销 input 监听器
            handle.app_handle.unlisten(handle.input_listener_id);
            // input_tx drop 后，IO 任务的 recv() 会返回 None，任务自然退出
        }

        // remove-then-close（见 drain::close_and_remove_drain）：先摘表项，
        // 孤儿 IO 任务手持同一 Arc，后续 push 被黑洞吸收，读到 EOF/Close
        // 自然退出（对齐本地 TerminalManager::take_session_handle 语义）。
        crate::common::terminal::drain::close_and_remove_drain(&self.drains, session_id);
    }

    /// Takes all buffered output bytes for a session (credit-pull protocol).
    /// 轮询降级路径专用：tick 即唤醒，竞态补发闭包保持为空；
    /// long-poll 路径经 `SessionDrain::notify_one` 唤醒，不走此处。
    #[must_use]
    pub fn take_drain(&self, session_id: &str) -> Option<Vec<u8>> {
        crate::common::terminal::drain::take_drain(&self.drains, session_id)
    }

    /// 取会话 drain 的共享句柄（多路复用 long-poll 集合构建用）。
    pub(crate) fn drain_handle(
        &self,
        session_id: &str,
    ) -> Option<std::sync::Arc<crate::common::terminal::drain::SessionDrain>> {
        crate::common::terminal::drain::get_drain(&self.drains, session_id)
    }

    /// 切换该会话的分离态（后台运行 / 接回界面）。
    #[must_use]
    pub fn set_drain_detached(&self, session_id: &str, detached: bool) -> bool {
        crate::common::terminal::drain::set_drain_detached(&self.drains, session_id, detached)
    }

    /// Long-poll drain: 有积压立即返回；空则挂起至 push/close/超时。
    /// closed/missing 返回 `None`（调用方转 `NotFound`，前端停止续挂）。
    pub(crate) async fn wait_drain(
        &self,
        session_id: &str,
        timeout: std::time::Duration,
    ) -> Option<Vec<u8>> {
        crate::common::terminal::drain::wait_drain(&self.drains, session_id, timeout).await
    }
}

pub(super) fn log_info(msg: &str) {
    log::info!("{}", msg);
}

pub(super) fn log_error(msg: &str) {
    log::error!("{}", msg);
}
