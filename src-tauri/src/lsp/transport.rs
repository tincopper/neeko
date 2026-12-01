//! LSP transport layer: Tauri IPC events and WebSocket placeholder.
//!
//! Defines the [`LspTransport`] trait and the default [`IpcTransport`] implementation.
use tauri::Emitter;

use super::types::{LSP_APPLY_EDIT_EVENT, LSP_DIAG_EVENT, LSP_PROGRESS_EVENT, LSP_SESSION_EVENT};

/// Trait for delivering LSP-originated data to the frontend.
///
/// Current implementation uses Tauri IPC events. A future WebSocket
/// implementation would swap in a `WebSocketTransport` without changing
/// any LSP session logic.
pub trait LspTransport: Send + Sync {
    /// Push diagnostics for a specific file URI to the frontend.
    /// `diagnostics` is the raw JSON array from the LSP server —
    /// emitted directly without intermediate parsing.
    fn push_diagnostics(
        &self,
        project_path: &str,
        uri: &str,
        diagnostics: serde_json::Value,
        version: Option<i64>,
    );

    /// Push a work-done progress notification to the frontend.
    fn push_progress(
        &self,
        _project_path: &str,
        _language_id: &str,
        _token: &str,
        _kind: ProgressKind,
        _message: Option<&str>,
        _percentage: Option<u32>,
    ) {
    }

    /// Hand a server-initiated `workspace/applyEdit` to the frontend.
    ///
    /// `edit` is the raw LSP `WorkspaceEdit` — passed through without parsing so
    /// the editor owns interpretation. Default no-op keeps test doubles small.
    fn push_apply_edit(&self, _project_path: &str, _language_id: &str, _edit: &serde_json::Value) {}

    /// Push a session lifecycle event (starting, ready, error, etc.) to the frontend.
    fn push_session_event(
        &self,
        _project_path: &str,
        _language_id: &str,
        _status: &str,
        _message: Option<&str>,
        _progress_pct: Option<u32>,
    ) {
    }
}

/// Kind of LSP progress update.
#[derive(Debug, Clone)]
pub enum ProgressKind {
    /// Progress has started.
    Begin,
    /// Progress update report.
    Report,
    /// Progress has ended.
    End,
}

// ═══════════════════════════════════════════════════════════════════════
// Event payloads (pure functions — the only testable contract of IPC)
// ═══════════════════════════════════════════════════════════════════════

// 事件名是常量（`types.rs`），所以**每个载荷都必须自带 `projectPath`** —— 它是前端
// 跨项目路由的唯一依据。抽成纯函数的原因：`IpcTransport` 需要 `AppHandle`（不可单测），
// 把契约搬到可测处，漏字段 / 丢既有字段都会直接变红。

/// 诊断事件载荷。`version` 必须在场：前端把它放进 `publishDiagnostics` 通知，
/// lsp-client 的版本门据此区分「这份诊断属于哪一版文本」（缺了就会把旧诊断按新文本
/// 套用，波浪线整体偏移）。
fn diagnostics_payload(
    project_path: &str,
    uri: &str,
    diagnostics: serde_json::Value,
    version: Option<i64>,
) -> serde_json::Value {
    serde_json::json!({
        "projectPath": project_path,
        "uri": uri,
        "diagnostics": diagnostics,
        "version": version,
    })
}

/// work-done 进度事件载荷（`kind` 在此归一成 LSP 词表的字符串）。
fn progress_payload(
    project_path: &str,
    language_id: &str,
    token: &str,
    kind: &ProgressKind,
    message: Option<&str>,
    percentage: Option<u32>,
) -> serde_json::Value {
    let kind_str = match kind {
        ProgressKind::Begin => "begin",
        ProgressKind::Report => "report",
        ProgressKind::End => "end",
    };
    serde_json::json!({
        "projectPath": project_path,
        "languageId": language_id,
        "token": token,
        "kind": kind_str,
        "message": message,
        "percentage": percentage,
    })
}

/// `workspace/applyEdit` 转发载荷。`edit` 是原始 LSP `WorkspaceEdit`，
/// **后端不解析**（解释权归编辑器）。
fn apply_edit_payload(
    project_path: &str,
    language_id: &str,
    edit: &serde_json::Value,
) -> serde_json::Value {
    serde_json::json!({
        "projectPath": project_path,
        "languageId": language_id,
        "edit": edit,
    })
}

/// 会话生命周期事件载荷。
fn session_payload(
    project_path: &str,
    language_id: &str,
    status: &str,
    message: Option<&str>,
    progress_pct: Option<u32>,
) -> serde_json::Value {
    serde_json::json!({
        "projectPath": project_path,
        "languageId": language_id,
        "status": status,
        "message": message,
        "progressPct": progress_pct,
    })
}

// ═══════════════════════════════════════════════════════════════════════
// IPC Transport (current default)
// ═══════════════════════════════════════════════════════════════════════

/// Transports LSP data via Tauri event emissions.
pub struct IpcTransport {
    app_handle: tauri::AppHandle,
}

impl IpcTransport {
    /// Create a new IPC transport backed by the given Tauri AppHandle.
    #[must_use]
    pub const fn new(app_handle: tauri::AppHandle) -> Self {
        Self { app_handle }
    }
}

impl LspTransport for IpcTransport {
    fn push_diagnostics(
        &self,
        project_path: &str,
        uri: &str,
        diagnostics: serde_json::Value,
        version: Option<i64>,
    ) {
        let payload = diagnostics_payload(project_path, uri, diagnostics, version);

        if let Err(e) = self.app_handle.emit(LSP_DIAG_EVENT, payload) {
            log::error!("[LSP] Failed to emit diagnostics event '{LSP_DIAG_EVENT}': {e}");
        }
    }

    fn push_progress(
        &self,
        project_path: &str,
        language_id: &str,
        token: &str,
        kind: ProgressKind,
        message: Option<&str>,
        percentage: Option<u32>,
    ) {
        let payload =
            progress_payload(project_path, language_id, token, &kind, message, percentage);

        if let Err(e) = self.app_handle.emit(LSP_PROGRESS_EVENT, payload) {
            log::error!("[LSP] Failed to emit progress event '{LSP_PROGRESS_EVENT}': {e}");
        }
    }

    fn push_apply_edit(&self, project_path: &str, language_id: &str, edit: &serde_json::Value) {
        let payload = apply_edit_payload(project_path, language_id, edit);
        if let Err(e) = self.app_handle.emit(LSP_APPLY_EDIT_EVENT, payload) {
            log::error!("[LSP] Failed to emit applyEdit event '{LSP_APPLY_EDIT_EVENT}': {e}");
        }
    }

    fn push_session_event(
        &self,
        project_path: &str,
        language_id: &str,
        status: &str,
        message: Option<&str>,
        progress_pct: Option<u32>,
    ) {
        let payload = session_payload(project_path, language_id, status, message, progress_pct);

        if let Err(e) = self.app_handle.emit(LSP_SESSION_EVENT, payload) {
            log::error!("[LSP] Failed to emit session event '{LSP_SESSION_EVENT}': {e}");
        }
    }
}

// ═══════════════════════════════════════════════════════════════════════
// WebSocket Transport (reserved for future phase)
// ═══════════════════════════════════════════════════════════════════════

/// Placeholder for future WebSocket-based transport.
///
/// When activated, this would:
/// 1. Run a local tokio-tungstenite server on a random port
/// 2. Return the port to the frontend via a Tauri command
/// 3. Frontend connects via `new WebSocket("ws://127.0.0.1:{port}")`
/// 4. All LSP messages stream bidirectionally over this socket
///
/// ```ignore
/// pub struct WebSocketTransport {
///     tx: tokio::sync::broadcast::Sender<WsMessage>,
///     port: u16,
/// }
///
/// impl LspTransport for WebSocketTransport { ... }
/// ```
#[allow(dead_code)]
pub struct WebSocketTransportPlaceholder;

#[cfg(test)]
mod tests {
    use super::*;

    // 载荷是**唯一**的身份载体：事件名是协议常量（`types.rs` 的 `LSP_*_EVENT`），
    // 跨项目路由完全靠 `projectPath`。漏带它 = 前端所有项目收到同一批事件
    // （串诊断），所以这四条把契约从不可测的 `IpcTransport`（需要 `AppHandle`）
    // 搬到可测的纯函数上。

    #[test]
    fn diagnostics_payload_carries_project_path() {
        let payload = diagnostics_payload(
            "/Users/x/My Project",
            "file:///p/a.go",
            serde_json::json!([{ "message": "boom" }]),
            Some(3),
        );
        assert_eq!(payload["projectPath"], "/Users/x/My Project");
        // 既有字段不丢：uri 是诊断归属文件，version 决定 lsp-client 的版本门。
        assert_eq!(payload["uri"], "file:///p/a.go");
        assert_eq!(payload["version"], 3);
        assert_eq!(payload["diagnostics"][0]["message"], "boom");
    }

    #[test]
    fn progress_payload_carries_project_path() {
        let payload = progress_payload(
            "/Users/x/neeko.v2",
            "java",
            "import-1",
            &ProgressKind::Report,
            Some("importing"),
            Some(42),
        );
        assert_eq!(payload["projectPath"], "/Users/x/neeko.v2");
        assert_eq!(payload["languageId"], "java");
        assert_eq!(payload["token"], "import-1");
        assert_eq!(payload["kind"], "report");
        assert_eq!(payload["message"], "importing");
        assert_eq!(payload["percentage"], 42);
    }

    #[test]
    fn apply_edit_payload_carries_project_path() {
        let edit = serde_json::json!({ "changes": {} });
        let payload = apply_edit_payload("C:\\Users\\x\\proj", "go", &edit);
        assert_eq!(payload["projectPath"], "C:\\Users\\x\\proj");
        assert_eq!(payload["languageId"], "go");
        // `edit` 原样透传（后端不解析 WorkspaceEdit）。
        assert_eq!(payload["edit"], edit);
    }

    #[test]
    fn session_payload_carries_project_path() {
        let payload = session_payload("/p", "go", "ready", Some("running"), Some(80));
        assert_eq!(payload["projectPath"], "/p");
        assert_eq!(payload["languageId"], "go");
        assert_eq!(payload["status"], "ready");
        assert_eq!(payload["message"], "running");
        assert_eq!(payload["progressPct"], 80);
    }

    /// 事件名必须与 `projectPath` 无关（红线 5：事件名是协议常量，身份走载荷）。
    /// 任意路径都不改变 emit 的名字 —— 这是本任务要消灭的失败类别本身。
    #[test]
    fn event_names_are_constants_independent_of_project_path() {
        assert_eq!(LSP_DIAG_EVENT, "lsp-diagnostics");
        assert_eq!(LSP_PROGRESS_EVENT, "lsp-progress");
        assert_eq!(LSP_SESSION_EVENT, "lsp-session");
        assert_eq!(LSP_APPLY_EDIT_EVENT, "lsp-apply-edit");
    }
}
