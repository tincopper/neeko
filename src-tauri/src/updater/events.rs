//! 更新状态事件：名字的唯一 Rust 侧来源（红线 5），前端见 `src/shared/events.ts`。

use tauri::{AppHandle, Emitter};

use super::manager::StatusSink;
use super::types::UpdateStatus;

/// 更新状态快照事件。名字是 opaque 地址，不带版本号或路径（红线 5）。
pub const UPDATER_STATUS_EVENT: &str = "updater://status";

/// 把状态快照发成 Tauri 事件的生产 sink。
pub struct TauriStatusSink {
    app: AppHandle,
}

impl TauriStatusSink {
    /// 以应用句柄构造。
    #[must_use]
    pub const fn new(app: AppHandle) -> Self {
        Self { app }
    }
}

impl StatusSink for TauriStatusSink {
    fn publish(&self, status: &UpdateStatus) {
        if let Err(err) = self.app.emit(UPDATER_STATUS_EVENT, status) {
            // 广播失败（窗口已销毁等）不影响状态机；前端挂载时仍能读到快照。
            log::warn!("emit {UPDATER_STATUS_EVENT} failed: {err}");
        }
    }
}
