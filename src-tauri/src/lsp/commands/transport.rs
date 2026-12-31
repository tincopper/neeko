//! LSP JSON-RPC 传输代理与参数解析。

use serde_json::Value;
use tauri::State;

use crate::lsp::types::enforce_response_bytes;
use crate::AppError;
use crate::AppStateWrapper;

use super::session::ensure_session_async;

/// `lsp_transport` 的**唯一成功出口**：把已序列化的响应体过一遍字节预算（红线 4）。
///
/// 所有分支（initialize 缓存能力 / shutdown / 请求响应 / 通知返回 `{}`）都必须经此
/// 返回 —— 预算只在单出口生效，否则任何新增分支都会绕开它。量的是**已存在的
/// `String` 长度**，零额外序列化成本。
fn transport_response(method: &str, body: String) -> Result<String, AppError> {
    enforce_response_bytes(method, body.len())?;
    Ok(body)
}

/// Extract the LSP `textDocument/uri` field from a request/notification params.
///
/// The same JSON pointer is read in several commands; centralising it keeps the
/// lookup string in one spot and makes future LSP-schema drift local.
pub(super) fn text_document_uri(params: &serde_json::Value) -> Option<&str> {
    params.pointer("/textDocument/uri").and_then(|v| v.as_str())
}

/// `textDocument/didChange` 的全量同步判定：`contentChanges` 里**没有 `range`**
/// 时返回新全文，否则（增量同步）返回 `None`。
///
/// 为什么后端要区分：增量同步只给出 range + 片段，而 Neeko 没有编辑器缓冲区，
/// 重建不出全文。伪造「新文本」会让重启重放（`reopen_documents`）拿错文本去
/// didOpen，服务器按错位内容算出的诊断坐标与编辑器整体偏 —— 所以增量时只推版本、
/// 文本留旧值并标记可能陈旧。
#[must_use]
pub(crate) fn did_change_full_text(params: &Value) -> Option<&str> {
    let changes = params.get("contentChanges")?.as_array()?;
    if changes.is_empty() || changes.iter().any(|c| c.get("range").is_some()) {
        return None;
    }
    // 规范形态是单条 `{ text }`；畸形载荷取最后一条（服务器也是逐条应用，末尾即终态）。
    changes.last()?.get("text")?.as_str()
}

// ═══════════════════════════════════════════════════════════════════════
// JSON-RPC Transport Proxy (for @codemirror/lsp-client)
// ═══════════════════════════════════════════════════════════════════════

/// Raw JSON-RPC transport proxy.
///
/// Receives a JSON-RPC message string from the frontend
/// (via @codemirror/lsp-client), routes it to the LSP server,
/// and returns the raw JSON-RPC response string.
///
/// Special handling:
/// - `initialize`: returns cached capabilities (already negotiated by Rust)
/// - `initialized`: acknowledged without forwarding (already sent by Rust)
/// - All other requests/notifications: forwarded to LSP server
#[tauri::command]
pub async fn lsp_transport(
    project_path: String,
    language_id: String,
    message: String,
    state: State<'_, AppStateWrapper>,
) -> Result<String, AppError> {
    let parsed: Value = serde_json::from_str(&message)
        .map_err(|e| AppError::Lsp(format!("Invalid JSON-RPC: {}", e)))?;

    let method = parsed["method"]
        .as_str()
        .ok_or_else(|| AppError::Lsp("Missing method in JSON-RPC message".into()))?;
    let params = parsed.get("params").cloned().unwrap_or(Value::Null);
    let id = parsed.get("id").cloned();

    // Ensure session exists (handles LSP process spawn + Rust-side init handshake)
    let doc_uri = text_document_uri(&params);
    ensure_session_async(&state, &project_path, &language_id, doc_uri).await?;

    // ── initialize: return cached capabilities ─────────────────────────
    if method == "initialize" {
        let caps = state
            .lsp_manager
            .get_capabilities(&project_path, &language_id)
            .unwrap_or_else(|| serde_json::json!({}));
        return transport_response(
            method,
            serde_json::to_string(&serde_json::json!({
                "jsonrpc": "2.0",
                "id": id,
                "result": caps,
            }))
            .map_err(AppError::from)?,
        );
    }

    // ── initialized: already sent by Rust, no-op ──────────────────────
    if method == "initialized" {
        return transport_response(method, "{}".into());
    }

    // ── shutdown / exit: handled gracefully ──────────────────────────
    if method == "shutdown" {
        return transport_response(
            method,
            serde_json::to_string(&serde_json::json!({
                "jsonrpc": "2.0",
                "id": id,
                "result": null,
            }))
            .map_err(AppError::from)?,
        );
    }

    // ── Request (has id): forward to LSP server, return response ─────
    if id.is_some() && !id.as_ref().map(|v| v.is_null()).unwrap_or(false) {
        let result = state
            .lsp_manager
            .send_request_async(&project_path, &language_id, method, params, false)
            .await?;
        return transport_response(
            method,
            serde_json::to_string(&serde_json::json!({
                "jsonrpc": "2.0",
                "id": id,
                "result": result,
            }))
            .map_err(AppError::from)?,
        );
    }

    // ── Notification (no id)：didOpen 由唯一出口接管，其余原样转发 ──
    //
    // didOpen **必须在这里 return**：`send_did_open` 已经把它发出去并登记，
    // 若继续走下面的通用转发，同一毫秒会向服务器发两条 didOpen —— rust-analyzer
    // 报 `duplicate DidOpenTextDocument`（实测 11:28:34.600 两条同版本消息）。
    if method == "textDocument/didOpen" {
        let uri = text_document_uri(&params);
        if let (Some(uri), Some(text), Some(version)) = (
            uri,
            params
                .pointer("/textDocument/text")
                .and_then(|v| v.as_str()),
            params
                .pointer("/textDocument/version")
                .and_then(|v| v.as_i64()),
        ) {
            // 幂等归一（重复 didOpen 先补 didClose）与登记都在 `send_did_open` 里。
            let _ =
                state
                    .lsp_manager
                    .send_did_open(&project_path, &language_id, uri, text, version);
        } else {
            // 畸形载荷：缺 uri / text / version 之一时静默丢弃会让服务器错过文档，
            // 前端诊断随之缺失 —— 必须留下痕迹而不是无声 return。
            log::warn!(
                "[LSP] malformed textDocument/didOpen (uri={:?}): text or version missing",
                uri
            );
        }
        return transport_response(method, "{}".into());
    }

    if method == "textDocument/didClose" {
        if let Some(uri) = text_document_uri(&params) {
            state
                .lsp_manager
                .unregister_open_document(&project_path, &language_id, uri);
        }
    }

    if method == "textDocument/didChange" {
        if let (Some(uri), Some(version)) = (
            text_document_uri(&params),
            params
                .pointer("/textDocument/version")
                .and_then(|v| v.as_i64()),
        ) {
            // 登记表与服务器同源：全量同步 → 文本 + 版本；增量 → 只推版本。
            // 未登记的 uri 不造条目（登记表 = 我们确实 didOpen 过的文档）。
            state.lsp_manager.record_document_change(
                &project_path,
                &language_id,
                uri,
                version,
                did_change_full_text(&params),
            );
        } else {
            // 畸形载荷：静默跳过会让登记表停在旧版本，重启重放随之陈旧。
            log::warn!("[LSP] malformed textDocument/didChange: uri or version missing");
        }
    }

    state
        .lsp_manager
        .send_notification(&project_path, &language_id, method, params)?;
    transport_response(method, "{}".into())
}
