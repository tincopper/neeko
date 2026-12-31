use std::sync::{Arc, Mutex};

use serde_json::Value;

use super::super::attempts::DebugAttemptEvent;
use super::super::events::DapEventSink;
use super::super::types::{DapEventPayload, DapSessionInfo};

/// [`DapEventSink`] 的记录实现：把事件留在内存里供断言。
///
/// 内部锁用 `std::sync::Mutex` + `expect`：临界区只有 `Vec::push`，中毒即不可恢复，
/// 且这是测试代码（quality-guidelines 允许测试内 `expect`）。
#[derive(Default)]
pub struct RecordingSink {
    debug_events: Mutex<Vec<DapEventPayload>>,
    statuses: Mutex<Vec<DapSessionInfo>>,
    attempt_events: Mutex<Vec<DebugAttemptEvent>>,
}

impl RecordingSink {
    /// Create a shared recording sink.
    #[must_use]
    pub fn new() -> Arc<Self> {
        Arc::new(Self::default())
    }

    /// 已记录的调试事件（`DAP_EVENT`）。
    #[must_use]
    pub fn debug_events(&self) -> Vec<DapEventPayload> {
        self.debug_events
            .lock()
            .expect("infallible: recording sink")
            .clone()
    }

    /// 已记录的事件 kind 序列（`output` / `stopped` / `terminated` …）。
    #[must_use]
    pub fn kinds(&self) -> Vec<String> {
        self.debug_events().into_iter().map(|e| e.kind).collect()
    }

    /// 已记录的 Debug Console 文本（`kind == "output"`，去掉行尾换行）。
    #[must_use]
    pub fn outputs(&self) -> Vec<String> {
        self.debug_events()
            .into_iter()
            .filter(|e| e.kind == "output")
            .filter_map(|e| {
                e.body
                    .get("output")
                    .and_then(Value::as_str)
                    .map(|s| s.trim_end().to_string())
            })
            .collect()
    }

    /// 已记录的会话状态快照（`status` 字段）。
    #[must_use]
    pub fn statuses(&self) -> Vec<String> {
        self.statuses
            .lock()
            .expect("infallible: recording sink")
            .iter()
            .map(|i| i.status.clone())
            .collect()
    }

    /// 是否出现过某 kind 的调试事件。
    #[must_use]
    pub fn has_kind(&self, kind: &str) -> bool {
        self.kinds().iter().any(|k| k == kind)
    }

    /// 已记录的 operation attempt 快照事件。
    #[must_use]
    pub fn attempt_events(&self) -> Vec<DebugAttemptEvent> {
        self.attempt_events
            .lock()
            .expect("infallible: recording sink")
            .clone()
    }
}

impl DapEventSink for RecordingSink {
    fn debug_event(&self, payload: DapEventPayload) {
        self.debug_events
            .lock()
            .expect("infallible: recording sink")
            .push(payload);
    }

    fn session_status(&self, info: DapSessionInfo) {
        self.statuses
            .lock()
            .expect("infallible: recording sink")
            .push(info);
    }

    fn attempt_event(&self, event: DebugAttemptEvent) {
        self.attempt_events
            .lock()
            .expect("infallible: recording sink")
            .push(event);
    }
}
