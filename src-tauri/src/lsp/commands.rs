use std::sync::Arc;

use serde_json::Value;
use tauri::State;

use crate::common::runtime::run_blocking_result;
use crate::lsp::symbol::UnifiedLocation;
use crate::lsp::types::{enforce_response_bytes, LspSessionInfo};
use crate::AppError;
use crate::AppStateWrapper;

/// `lsp_transport` 的**唯一成功出口**：把已序列化的响应体过一遍字节预算（红线 4）。
///
/// 所有分支（initialize 缓存能力 / shutdown / 请求响应 / 通知返回 `{}`）都必须经此
/// 返回 —— 预算只在单出口生效，否则任何新增分支都会绕开它。量的是**已存在的
/// `String` 长度**，零额外序列化成本。
fn transport_response(method: &str, body: String) -> Result<String, AppError> {
    enforce_response_bytes(method, body.len())?;
    Ok(body)
}

/// jdtls 非标准类内容请求（`ClassfileContentHandler` 路由；`JDTLanguageServer`
/// 本体字符串表实测，`java/classContents` 不存在）。
const JDT_CLASS_FILE_CONTENTS_METHOD: &str = "java/classFileContents";

/// Extract the LSP `textDocument/uri` field from a request/notification params.
///
/// The same JSON pointer is read in several commands; centralising it keeps the
/// lookup string in one spot and makes future LSP-schema drift local.
fn text_document_uri(params: &serde_json::Value) -> Option<&str> {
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

/// Resolve project execution environment and record it on the LSP manager
/// before any session spawn / binary check.
fn bind_project_exec_target(state: &AppStateWrapper, project_path: &str) -> Result<(), AppError> {
    let env = state.environment_for_project_path(project_path)?;
    state
        .lsp_manager
        .set_project_exec_target(project_path, env.to_exec_target());
    Ok(())
}

/// Run blocking session-creation work on the business AppRuntime pool
/// so it never occupies a tokio worker thread (and is safe without a current Handle).
///
/// 返回会话 key：会话身份由 manager 单点生成，命令层不得自行拼接（重启路径需要
/// 该 key 生成错误文案）。
async fn ensure_session_async(
    state: &AppStateWrapper,
    project_path: &str,
    language_id: &str,
    document_uri: Option<&str>,
) -> Result<String, AppError> {
    bind_project_exec_target(state, project_path)?;
    let manager = Arc::clone(&state.lsp_manager);
    // Own the URI before entering `spawn_blocking` so the closure captures an
    // `Option<String>` directly — avoids an extra per-call `.to_string()` inside
    // the blocking closure and keeps the move list explicit.
    let doc = document_uri.map(str::to_string);
    let runtime = manager.runtime();
    let pp = project_path.to_string();
    let lid = language_id.to_string();
    runtime
        .spawn_blocking(move || manager.get_or_create_session(&pp, &lid, doc.as_deref()))
        .await
        .map_err(|e| AppError::Lsp(format!("spawn_blocking join error: {}", e)))?
}

/// Read a file on the OS blocking pool — async commands must never call
/// `std::fs` directly on a tokio worker thread.
///
// ═══════════════════════════════════════════════════════════════════════
// Core LSP commands
// ═══════════════════════════════════════════════════════════════════════

#[tauri::command]
/// Send an LSP request asynchronously, auto-opening the document if needed.
pub async fn lsp_request(
    project_path: String,
    language_id: String,
    method: String,
    params: Value,
    state: State<'_, AppStateWrapper>,
) -> Result<Value, AppError> {
    // Auto-open the document if needed — resolve the URI first so a fresh
    // TypeScript session can be rooted at the document's own project.
    let doc_uri = text_document_uri(&params);
    ensure_session_async(&state, &project_path, &language_id, doc_uri).await?;

    // Ensure the document is known by the server before sending a document request.
    // 代开统一走 `document_open::ensure_document_open`（唯一入口：版本号由登记表推进、
    // 重复 didOpen 先补 didClose）—— 曾经在此内联「手写 version:1 + 裸发」，导致同一
    // uri 两条 didOpen 且版本分叉，服务器推的诊断被客户端版本门整批丢弃。
    if let Some(uri) = doc_uri {
        crate::lsp::document_open::ensure_document_open(&state, &project_path, &language_id, uri)
            .await;
    } else {
        log::warn!(
            "[LSP] No textDocument/uri found in params for method={}",
            method
        );
    }

    let value = state
        .lsp_manager
        .send_request_async(&project_path, &language_id, &method, params, false)
        .await?;

    // 预算判定必须自己再序列化一次（Tauri 随后还要再序列化一遍用于 IPC）：
    // **多一次序列化是有意的** —— 不知道长度就无法判定，而把 50MB 丢进 IPC 的
    // 代价（主线程 JSON clone / WebView eval）远大于 2MB 量级多几十毫秒。
    let bytes = serde_json::to_vec(&value).map_err(AppError::from)?.len();
    enforce_response_bytes(&method, bytes)?;
    Ok(value)
}

#[tauri::command]
/// Send an LSP notification, creating the session if needed.
pub async fn lsp_notification(
    project_path: String,
    language_id: String,
    method: String,
    params: Value,
    state: State<'_, AppStateWrapper>,
) -> Result<(), AppError> {
    let doc_uri = text_document_uri(&params);
    ensure_session_async(&state, &project_path, &language_id, doc_uri).await?;
    state
        .lsp_manager
        .send_notification(&project_path, &language_id, &method, params)
}

#[tauri::command]
/// Close an LSP session.
pub fn lsp_close_session(
    project_path: String,
    language_id: String,
    state: State<AppStateWrapper>,
) -> Result<(), AppError> {
    state.lsp_manager.close_session(&project_path, &language_id)
}

#[tauri::command]
/// List all active LSP sessions.
pub fn lsp_list_sessions(state: State<AppStateWrapper>) -> Result<Vec<LspSessionInfo>, AppError> {
    Ok(state.lsp_manager.list_sessions())
}

// ═══════════════════════════════════════════════════════════════════════
// LSP Session Lifecycle
// ═══════════════════════════════════════════════════════════════════════

#[tauri::command]
/// Restart an LSP session for a project and language.
pub async fn lsp_restart_session(
    project_path: String,
    language_id: String,
    state: State<'_, AppStateWrapper>,
) -> Result<LspSessionInfo, AppError> {
    // 静默关闭（重启是替换而非结束，不向状态栏宣告 `stopped`），并**等它收口**：
    // 紧接着就要建新会话，而服务器共享磁盘上的会话数据目录（jdtls 的 `-data` 带锁）。
    state
        .lsp_manager
        .close_session_for_restart(&project_path, &language_id)
        .await;

    // Re-create session (triggers lazy init + reopen docs on next request).
    // 重建走统一的阻塞隔离路径 —— 状态栏「崩溃重试」一键触达，绝不允许在
    // async 命令里同步跑完整 initialize 握手（红线 3/7）。
    let key = ensure_session_async(&state, &project_path, &language_id, None).await?;

    state
        .lsp_manager
        .list_sessions()
        .into_iter()
        // 结构化比对（不拼接 key 字符串），避免命令层复制会话身份的表示。
        .find(|s| s.project_path == project_path && s.language_id == language_id)
        .ok_or_else(|| AppError::Lsp(format!("Failed to restart session: {}", key)))
}

#[tauri::command]
/// Stop an LSP session.
pub fn lsp_stop_session(
    project_path: String,
    language_id: String,
    state: State<AppStateWrapper>,
) -> Result<(), AppError> {
    state.lsp_manager.close_session(&project_path, &language_id)
}

#[tauri::command]
/// Runtime metadata for a session (version/commit/date + memory snapshot).
pub fn lsp_get_server_info(
    project_path: String,
    language_id: String,
    state: State<AppStateWrapper>,
) -> Result<crate::lsp::types::LspServerInfo, AppError> {
    state
        .lsp_manager
        .get_server_info(&project_path, &language_id)
}

#[tauri::command]
/// Recent stderr log lines for a session (for Console View Logs).
///
/// 快照构造（最多 500 条/字节预算）与锁竞争隔离到阻塞池；Console 面板 2s 轮询不再打主线程。
pub async fn lsp_get_server_logs(
    project_path: String,
    language_id: String,
    limit: Option<usize>,
    state: State<'_, AppStateWrapper>,
) -> Result<Vec<crate::lsp::types::LspServerLogEntry>, AppError> {
    let manager = Arc::clone(&state.lsp_manager);
    run_blocking_result(move || manager.get_server_logs(&project_path, &language_id, limit)).await
}

#[tauri::command]
/// Stop every active LSP session for a project.
pub fn lsp_stop_all_sessions(
    project_path: String,
    state: State<AppStateWrapper>,
) -> Result<(), AppError> {
    state
        .lsp_manager
        .stop_all_sessions_for_project(&project_path);
    Ok(())
}

#[tauri::command]
/// Restart every active LSP session for a project.
pub async fn lsp_restart_all_sessions(
    project_path: String,
    state: State<'_, AppStateWrapper>,
) -> Result<(), AppError> {
    bind_project_exec_target(&state, &project_path)?;
    let languages = state
        .lsp_manager
        .session_language_ids_for_project(&project_path);
    for language_id in languages {
        // 同上：静默关闭 + 等收口（避免新会话与未退出的旧进程抢同一把 workspace 锁）。
        state
            .lsp_manager
            .close_session_for_restart(&project_path, &language_id)
            .await;
        ensure_session_async(&state, &project_path, &language_id, None).await?;
    }
    Ok(())
}

/// Detect project languages from root markers (no server spawn).
/// Uses the project's `primary_language` override when the path matches a known project.
#[tauri::command]
pub fn lsp_detect_project_profile(
    project_path: String,
    state: State<'_, AppStateWrapper>,
) -> Result<crate::lsp::ProjectLanguageProfile, AppError> {
    let env = state.environment_for_project_path(&project_path)?;
    let primary_override = state
        .project_manager
        .lock()
        .map_err(AppError::from)?
        .list_projects()
        .into_iter()
        .find(|p| p.path.to_string_lossy() == project_path)
        .and_then(|p| p.primary_language);
    state
        .lsp_manager
        .set_project_exec_target(&project_path, env.to_exec_target());
    Ok(state
        .lsp_manager
        .activate_project(&project_path, primary_override.as_deref()))
}

/// Soft-warm check: whether the language server binary is available in the
/// project's execution environment (Local / WSL / SSH). Does not spawn the server.
///
/// `project_path` resolves Local/WSL/SSH; when omitted, uses the active project.
#[tauri::command]
pub async fn lsp_check_server_installed(
    language_id: String,
    project_path: Option<String>,
    state: State<'_, AppStateWrapper>,
) -> Result<bool, AppError> {
    let env = match project_path.as_deref() {
        Some(path) => state.environment_for_project_path(path)?,
        None => state.active_project_environment()?,
    };
    let target = env.to_exec_target();
    if let Some(path) = project_path.as_deref() {
        state
            .lsp_manager
            .set_project_exec_target(path, target.clone());
    }
    // Resolve binary name from the live plugin registry (not a hard-coded map).
    let binary = state
        .lsp_manager
        .plugin_server_binary(&language_id)
        .ok_or_else(|| {
            AppError::Lsp(format!(
                "No LSP plugin registered for language: {language_id}"
            ))
        })?;
    // check_binary_installed 内部对 WSL/SSH 走同步命令执行（command_exists_blocking），
    // 必须放入 blocking 线程池，避免在 async driver 线程内构建 runtime 导致 panic。
    let target = target.clone();
    let binary = binary.to_string();
    crate::common::runtime::run_blocking(move || {
        Ok::<_, AppError>(crate::lsp::installer::check_binary_installed(
            &binary, &target,
        ))
    })
    .await?
}

/// 外部根快照（子任务 1）：探针在项目目标环境执行，结果按 (project, language) 缓存。
///
/// 薄命令（红线 6）：只绑定项目执行目标并调度 manager；`force=true` 时重探刷新。
#[tauri::command]
pub async fn lsp_external_roots(
    project_path: String,
    language_id: String,
    force: Option<bool>,
    state: State<'_, AppStateWrapper>,
) -> Result<crate::lsp::ExternalRootSnapshot, AppError> {
    bind_project_exec_target(&state, &project_path)?;
    state
        .lsp_manager
        .external_root_snapshot(&project_path, &language_id, force.unwrap_or(false))
        .await
}

/// 列举外部根文件/目录（子任务 3/4）：门控命中后按项目目标环境列举。
///
/// 薄命令（红线 6）：绑定项目执行目标后调度 manager；`root_path` 必须在
/// 该项目该语言的注册表快照中 available（否则 InvalidInput，红线 8）。
#[tauri::command]
pub async fn lsp_list_external_root_files(
    project_path: String,
    language_id: String,
    root_path: String,
    subpath: Option<String>,
    max_depth: Option<u32>,
    // 是否按语言源码扩展名过滤：缺省 true（Quick Open 既有语义），
    // 文件树传 false 以显示库内全部文件。
    filter_extensions: Option<bool>,
    state: State<'_, AppStateWrapper>,
) -> Result<crate::lsp::ExternalRootListing, AppError> {
    bind_project_exec_target(&state, &project_path)?;
    state
        .lsp_manager
        .list_external_root_files(
            &project_path,
            &language_id,
            &root_path,
            subpath.as_deref(),
            max_depth,
            filter_extensions.unwrap_or(true),
        )
        .await
}

/// 读归档根内的一个条目（JDK `src.zip` / Maven `-sources.jar` 源码）。
///
/// 薄命令（红线 6）：绑定项目执行目标后调度 manager。门控与列举同源
/// （`root_path` 必须命中该语言快照中 available 的归档根，红线 8）；条目落盘布局由
/// 插件声明（红线 15），因此返回的 `path` 与定义跳转打开的是同一文件身份。
#[tauri::command]
pub async fn lsp_read_external_archive_entry(
    project_path: String,
    language_id: String,
    root_path: String,
    entry: String,
    state: State<'_, AppStateWrapper>,
) -> Result<crate::lsp::external_archive::ArchiveEntryContent, AppError> {
    bind_project_exec_target(&state, &project_path)?;
    state
        .lsp_manager
        .read_external_archive_entry(&project_path, &language_id, &root_path, &entry)
        .await
}

/// 下载一个二进制归档的源码包（IDEA 的 Download Sources）。
///
/// 薄命令（红线 6）：绑定项目执行目标后调度 manager。门控与归档列举同源
/// （`archive_path` 必须是注册根之下的可浏览归档文件，红线 8）；「源码在哪」由插件
/// 声明的下载实现回答（红线 15）。仅 Local（远程落盘属独立工作）。
#[tauri::command]
pub async fn lsp_download_archive_sources(
    project_path: String,
    language_id: String,
    archive_path: String,
    state: State<'_, AppStateWrapper>,
) -> Result<crate::lsp::source_download::SourceDownloadOutcome, AppError> {
    bind_project_exec_target(&state, &project_path)?;
    state
        .lsp_manager
        .download_archive_sources(&project_path, &language_id, &archive_path)
        .await
}

/// 前端视图声明持有该文档（编辑器挂载时调用）。
///
/// 为什么需要：后端代开只能读**磁盘**文本，而编辑器手里的可能是未保存缓冲区 ——
/// 代开会让服务器按旧文本计算诊断，位置与编辑器文本错位（2026-09-21 实测：
/// 波浪线整体偏移）。持有期间后端不再代开，didOpen 完全由编辑器负责。
#[tauri::command]
pub fn lsp_claim_document(
    project_path: String,
    language_id: String,
    uri: String,
    state: State<'_, AppStateWrapper>,
) -> Result<(), AppError> {
    state
        .lsp_manager
        .claim_document(&project_path, &language_id, &uri);
    Ok(())
}

/// 前端视图释放持有（最后一个视图卸载时调用）。
#[tauri::command]
pub fn lsp_release_document(
    project_path: String,
    language_id: String,
    uri: String,
    state: State<'_, AppStateWrapper>,
) -> Result<(), AppError> {
    state
        .lsp_manager
        .release_document(&project_path, &language_id, &uri);
    Ok(())
}

/// Full extension → language map (built-in + custom) for the frontend router.
#[tauri::command]
pub fn lsp_get_extension_map(
    state: State<'_, AppStateWrapper>,
) -> Result<Vec<crate::lsp::LspExtensionMapEntry>, AppError> {
    Ok(state.lsp_manager.extension_map())
}

/// Extensions claimed by more than one language server (winner = last registration).
#[tauri::command]
pub fn lsp_get_extension_conflicts(
    state: State<'_, AppStateWrapper>,
) -> Result<Vec<crate::lsp::LspExtensionConflict>, AppError> {
    Ok(state.lsp_manager.extension_conflicts())
}

/// Apply LSP settings from the full app config (reads `config.lsp`).
#[tauri::command]
pub fn lsp_apply_settings(
    state: State<'_, AppStateWrapper>,
) -> Result<Vec<crate::lsp::LspExtensionMapEntry>, AppError> {
    let config = state
        .storage_manager
        .load_config()
        .map_err(AppError::from)?;
    state.lsp_manager.apply_settings_from_json(&config);
    Ok(state.lsp_manager.extension_map())
}

/// 设置变更后向受影响的活跃会话推送 `workspace/didChangeConfiguration`。
///
/// 命令层保持极薄（红线 6）：只做参数接收 + 调度，判定与发送全在 manager。
///
/// 返回实际收到推送的会话数 —— 前端据此区分「已热更新」与「需要重启」。
#[tauri::command]
pub fn lsp_push_settings_change(
    project_path: String,
    changed: serde_json::Value,
    state: State<'_, AppStateWrapper>,
) -> Result<usize, AppError> {
    Ok(state
        .lsp_manager
        .push_settings_change(&project_path, &changed))
}

/// Resolve language id for a file path using the live registry (custom first).
#[tauri::command]
#[must_use]
pub fn lsp_resolve_language(
    file_path: String,
    state: State<'_, AppStateWrapper>,
) -> Option<String> {
    state.lsp_manager.resolve_language_for_path(&file_path)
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

/// Optimized go-to-definition: returns the LSP result plus preloaded target file content
/// so the frontend avoids a second `readFileContent` IPC round trip.
///
/// `probe` distinguishes best-effort decoration lookups (the Cmd/Ctrl+hover
/// link-highlight) from explicit user jumps: probes are single-flight among
/// themselves but can never cancel a real jump.
#[tauri::command]
pub async fn lsp_go_to_definition(
    project_path: String,
    language_id: String,
    uri: String,
    line: u32,
    character: u32,
    probe: bool,
    state: State<'_, AppStateWrapper>,
) -> Result<serde_json::Value, AppError> {
    let t0 = std::time::Instant::now();

    ensure_session_async(&state, &project_path, &language_id, Some(&uri)).await?;
    let t1 = t0.elapsed();
    log::info!("[perf] lsp_go_to_definition: session ready in {:?}", t1);

    // 代开统一走唯一入口（见 `document_open`）：jdt:// 虚拟文档自动跳过，已登记则 no-op。
    crate::lsp::document_open::ensure_document_open(&state, &project_path, &language_id, &uri)
        .await;

    let params = serde_json::json!({
        "textDocument": { "uri": &uri },
        "position": { "line": line, "character": character },
    });

    let lsp_result = state
        .lsp_manager
        .send_request_async(
            &project_path,
            &language_id,
            "textDocument/definition",
            params,
            probe,
        )
        .await?;
    let t2 = t0.elapsed();
    log::info!(
        "[perf] lsp_go_to_definition: LSP responded in {:?} (request took {:?})",
        t2,
        t2 - t1,
    );

    // 记录全部目标 uri 为预授权（供 lsp_read_preauthorized_file 读取项目外目标）
    state.lsp_manager.record_navigation_targets(
        &project_path,
        &language_id,
        &navigation_target_uris(&lsp_result),
    );

    let preload_target = state
        .lsp_manager
        .project_exec_target(&project_path)
        .unwrap_or(crate::common::executor::factory::ExecTarget::Local);
    let file_content = preload_navigation_target(&lsp_result, &preload_target).await;
    let t3 = t0.elapsed();
    log::info!(
        "[perf] lsp_go_to_definition: total {:?} (file read {:?})",
        t3,
        t3 - t2,
    );

    // fileContent 契约为纯文本（string | null）：组装逻辑抽为纯函数，契约由单元测试锁定
    navigation_response("textDocument/definition", lsp_result, file_content)
}

/// Go to the implementations of the symbol at a position
/// (`textDocument/implementation`) — the forward half of interface ↔ implementation.
///
/// 与 [`lsp_go_to_definition`] 共用同一条收尾路径（`UnifiedLocation` 归一 → preauth 记账 →
/// 首个目标内容预读），但**没有** `probe` 分支与「无结果时 hover 兜底」：本命令只由用户的
/// 显式跳转触发（键位 / 命令面板），一次查询就是一次用户意图。
///
/// 为什么必须是独立命令而不是前端直接 `lsp_request`：通用请求通道**不记账** preauth，
/// 项目外的实现目标（依赖源码 / `jdt://` 虚拟 uri）会被路径校验静默拒绝（红线 8）。
#[tauri::command]
pub async fn lsp_go_to_implementation(
    project_path: String,
    language_id: String,
    uri: String,
    line: u32,
    character: u32,
    state: State<'_, AppStateWrapper>,
) -> Result<serde_json::Value, AppError> {
    ensure_session_async(&state, &project_path, &language_id, Some(&uri)).await?;

    // 代开统一走唯一入口（见 `document_open`）：jdt:// 虚拟文档自动跳过，已登记则 no-op。
    crate::lsp::document_open::ensure_document_open(&state, &project_path, &language_id, &uri)
        .await;

    let params = serde_json::json!({
        "textDocument": { "uri": &uri },
        "position": { "line": line, "character": character },
    });
    let lsp_result = state
        .lsp_manager
        .send_request_async(
            &project_path,
            &language_id,
            "textDocument/implementation",
            params,
            false,
        )
        .await?;

    state.lsp_manager.record_navigation_targets(
        &project_path,
        &language_id,
        &navigation_target_uris(&lsp_result),
    );

    let preload_target = state
        .lsp_manager
        .project_exec_target(&project_path)
        .unwrap_or(crate::common::executor::factory::ExecTarget::Local);
    let file_content = preload_navigation_target(&lsp_result, &preload_target).await;
    navigation_response("textDocument/implementation", lsp_result, file_content)
}

/// Search workspace symbols (`workspace/symbol`) and pre-authorize every locatable target.
///
/// 为什么必须是专用命令：通用 `lsp_request` 不记账 preauth（lsp-domain.md 契约 2），
/// 外部结果（标准库 / 依赖源码 / `jdt://`）点击后会被路径校验拒绝。本命令与
/// definition / implementation / references 同族：发请求后把**响应实际给出的**目标 URI
/// 记账，项目外结果才可读。
///
/// 返回 `{ symbols, truncated }`：只含可定位（有 uri + range）的符号，且不同 URI 数
/// 不超过 preauth 每会话容量（64），使 palette 中可见项仍可打开。无 range 的
/// `WorkspaceSymbol` 不是可跳转目标（未声明 `workspace.symbol.resolveSupport`），跳过。
#[tauri::command]
pub async fn lsp_workspace_symbols(
    project_path: String,
    language_id: String,
    query: String,
    state: State<'_, AppStateWrapper>,
) -> Result<Value, AppError> {
    let trimmed = crate::lsp::workspace_symbol::normalize_query(&query)
        .map_err(|reason| AppError::InvalidInput(reason.to_string()))?;

    // 只有 { query }，没有 textDocument/uri：不代开任何文档（workspace/symbol 是工作区级）。
    ensure_session_async(&state, &project_path, &language_id, None).await?;

    let lsp_result = state
        .lsp_manager
        .send_request_async(
            &project_path,
            &language_id,
            "workspace/symbol",
            serde_json::json!({ "query": trimmed }),
            false,
        )
        .await?;

    // 红线 4：先对**原始**响应量长（超限 fail closed），再做可控筛选 —— 筛选不是截断。
    enforce_raw_response_bytes("workspace/symbol", &lsp_result)?;

    let extracted = crate::lsp::workspace_symbol::extract_workspace_symbols(&lsp_result);
    // 只记账返回结果中实际出现的不同 URI（≤ MAX_WORKSPACE_SYMBOL_URIS，与 preauth FIFO 容量一致）。
    // 判据单点在 `ExtractedWorkspaceSymbols::distinct_uris`，命令层不另写一份去重。
    let uris = extracted.distinct_uris();
    state
        .lsp_manager
        .record_navigation_targets(&project_path, &language_id, &uris);

    let response = serde_json::json!({
        "symbols": extracted.symbols,
        "truncated": extracted.truncated,
    });
    let bytes = serde_json::to_vec(&response).map_or(usize::MAX, |encoded| encoded.len());
    enforce_response_bytes("workspace/symbol", bytes)?;
    Ok(response)
}

/// Go to the references of the symbol at a position (`textDocument/references`).
///
/// 与 definition / implementation 同构的专用跳转命令：发请求后把响应中全部目标 uri
/// 记入 preauth（`navigation_target_uris` 同款归一），项目外引用（标准库/依赖源码）
/// 才可被 `lsp_read_preauthorized_file` 读取（Find Usages / References Peek 打开外部条目）。
/// 通用 `lsp_request` 仍不记账（lsp-domain.md 契约 2 不变）。
#[tauri::command]
pub async fn lsp_find_references(
    project_path: String,
    language_id: String,
    uri: String,
    line: u32,
    character: u32,
    state: State<'_, AppStateWrapper>,
) -> Result<serde_json::Value, AppError> {
    ensure_session_async(&state, &project_path, &language_id, Some(&uri)).await?;

    // 代开统一走唯一入口（见 `document_open`）：jdt:// 虚拟文档自动跳过，已登记则 no-op。
    crate::lsp::document_open::ensure_document_open(&state, &project_path, &language_id, &uri)
        .await;

    let params = serde_json::json!({
        "textDocument": { "uri": &uri },
        "position": { "line": line, "character": character },
        "context": { "includeDeclaration": true },
    });
    let lsp_result = state
        .lsp_manager
        .send_request_async(
            &project_path,
            &language_id,
            "textDocument/references",
            params,
            false,
        )
        .await?;

    // 与 definition / implementation 同一张 preauth 表：引用结果同样可能落在项目外。
    state.lsp_manager.record_navigation_targets(
        &project_path,
        &language_id,
        &navigation_target_uris(&lsp_result),
    );
    // 原样转发服务器响应也必须过红线 4 的字节预算（lsp-domain.md §7.9）。
    enforce_raw_response_bytes("textDocument/references", &lsp_result)?;
    Ok(lsp_result)
}

/// 服务器自述的导航能力（布尔投影，供前端门控 gutter / 层次视图）。
///
/// 无会话 / 缺字段 → `{ implementation: false, typeHierarchy: false }`，**不报错**：
/// 「不可用」是门控语义，不是失败。只读会话缓存，不唤醒 / 不重启服务器。
#[tauri::command]
pub fn lsp_server_capabilities(
    project_path: String,
    language_id: String,
    state: State<AppStateWrapper>,
) -> Result<crate::lsp::types::LspServerNavigationCapabilities, AppError> {
    Ok(state
        .lsp_manager
        .navigation_capabilities(&project_path, &language_id))
}

/// 跳转类响应（definition / implementation）的目标 uri 列表 —— preauth 记账的输入。
///
/// 两种跳转共用 `UnifiedLocation` 归一（`Location` / `LocationLink` 两种形态），因此
/// 新增跳转方法时不需要再写一份解析。去重 / 自身过滤是**前端语义层**的事（"接口"与
/// "实现"的关系判定），这里只报事实。
fn navigation_target_uris(lsp_result: &Value) -> Vec<String> {
    UnifiedLocation::from_definition_response(lsp_result)
        .into_iter()
        .map(|loc| loc.uri)
        .collect()
}

/// 预读首个跳转目标的文件内容（definition / implementation 共用）。
///
/// `target` 是项目执行环境（Local / WSL / SSH）：预读与代开必须与项目同环境，
/// 否则远程项目的外部目标会在本机盘上落空（调用方经 `project_exec_target` 解析）。
async fn preload_navigation_target(
    lsp_result: &Value,
    target: &crate::common::executor::factory::ExecTarget,
) -> Option<crate::common::types::FileContent> {
    let target_uri = UnifiedLocation::first_target_uri(lsp_result)?;
    // jdt:// 是 jdtls 的类文件虚拟 uri（JDK/依赖符号），不是文件路径——
    // 预读短路，避免把 uri 当路径读盘产生无谓错误日志；内容改由
    // `lsp_read_class_file_contents`（java/classFileContents）按需获取。
    if is_jdt_class_uri(&target_uri) {
        return None;
    }
    crate::common::file::reader::read_file(
        crate::common::file::reader::FileAccessScope::Trusted,
        crate::common::file::reader::FileReadRequest {
            address: crate::common::file::reader::FileAddress::absolute(
                target.clone(),
                target_uri.strip_prefix("file://").unwrap_or(&target_uri),
            ),
            // 预读内容随响应返回，512KB 对齐前端只读查看上限
            max_bytes: Some(crate::common::file::reader::MAX_EDITABLE_FILE_BYTES),
            oversize: crate::common::file::reader::OversizePolicy::Reject,
            detect_binary: false,
        },
    )
    .await
    .ok()
}

/// Assemble a navigation (definition / implementation) IPC response (pure, unit-testable).
///
/// `fileContent` 契约必须为纯文本（`string | null`）：前端 `lspApi.ts` 按此声明
/// 类型并直供 CodeMirror doc —— 整个 `FileContent` 对象误传会令 react-codemirror
/// 渲染崩溃。该契约由文件底部单元测试锁定。
///
/// 两种跳转共用**唯一出口**，红线 4 的字节预算也挂在这里：新增跳转方法时不可能
/// 绕开它（与 `lsp_transport` 的 `transport_response` 同构）。
/// 原样转发服务器响应的字节预算门（红线 4）：序列化后量长，超限直接失败不截断。
fn enforce_raw_response_bytes(method: &str, value: &Value) -> Result<(), AppError> {
    let bytes = serde_json::to_vec(value).map_or(usize::MAX, |encoded| encoded.len());
    enforce_response_bytes(method, bytes)
}

fn navigation_response(
    method: &str,
    lsp_result: Value,
    file_content: Option<crate::common::types::FileContent>,
) -> Result<Value, AppError> {
    let response = serde_json::json!({
        "lspResult": lsp_result,
        "fileContent": file_content.map(|f| f.content),
    });
    // `Value` 的序列化不会失败；万一失败按超限处理（fail closed），绝不静默放行。
    let bytes = serde_json::to_vec(&response).map_or(usize::MAX, |encoded| encoded.len());
    enforce_response_bytes(method, bytes)?;
    Ok(response)
}

/// 预授权跳转目标的读取（授权判定 + 寻址 + 读取）—— 命令体的可测部分。
///
/// 授权模型：uri 必须出现在该会话最近一次跳转响应中（`preauth` 表，definition 与
/// implementation 共用），前端无法伪造任意路径；读取前仍做 canonicalize + 大小上限防御。
async fn read_preauthorized_target(
    manager: &crate::lsp::manager::LspManager,
    project_path: &str,
    language_id: &str,
    uri: &str,
) -> Result<crate::common::types::FileContent, AppError> {
    if !manager.is_preauthorized(project_path, language_id, uri) {
        log::debug!(
            "[preauth] deny project={} language={} uri={}",
            project_path,
            language_id,
            uri
        );
        return Err(AppError::InvalidInput(
            "uri is not a pre-authorized navigation target".to_string(),
        ));
    }

    let raw_path = uri.strip_prefix("file://").unwrap_or(uri).to_string();
    // 通道按项目执行环境分发（Local fs / WSL+Remote shell）——与文件读取
    // 统一核心一致，不再有本地-only 特例
    let target = manager
        .project_exec_target(project_path)
        .unwrap_or(crate::common::executor::factory::ExecTarget::Local);

    crate::common::file::reader::read_file(
        crate::common::file::reader::FileAccessScope::Trusted,
        crate::common::file::reader::FileReadRequest {
            address: crate::common::file::reader::FileAddress::absolute(target, raw_path),
            max_bytes: Some(super::preauth::MAX_PREAUTH_READ_BYTES),
            oversize: crate::common::file::reader::OversizePolicy::Reject,
            detect_binary: false,
        },
    )
    .await
}

/// Read a file that was returned as a navigation target (definition /
/// implementation), even when it lives outside the project root (monorepo deps,
/// installed sources).
///
/// 授权与寻址在 [`read_preauthorized_target`]（可单测），本命令只做参数转发。
#[tauri::command]
pub async fn lsp_read_preauthorized_file(
    project_path: String,
    language_id: String,
    uri: String,
    state: State<'_, AppStateWrapper>,
) -> Result<crate::common::types::FileContent, AppError> {
    read_preauthorized_target(&state.lsp_manager, &project_path, &language_id, &uri).await
}

/// Whether a definition-target uri is a jdtls class-file uri (`jdt://…`).
///
/// jdtls reports JDK / dependency symbols as virtual `jdt://` class-file uris
/// instead of filesystem paths. Such uris must never be treated as paths —
/// their content is fetched on demand via the non-standard `java/classFileContents`
/// request (see [`lsp_read_class_file_contents`]). Pure so the gate is
/// unit-testable without session state.
#[must_use]
fn is_jdt_class_uri(uri: &str) -> bool {
    uri.starts_with("jdt://")
}

/// Fetch jdtls class-file content (attached source or decompiled) for a
/// `jdt://` go-to-definition target.
///
/// 授权模型与 [`lsp_read_preauthorized_file`] 一致：uri 必须是 `jdt://` 类文件
/// uri，且出现在该会话最近一次跳转响应中（preauth 表），前端无法伪造
/// 任意 jdt uri。实现转发 jdtls 非标准请求 `java/classFileContents`
/// （`ClassfileContentHandler` 返回文件内容字符串）；命令体保持极薄——门控 +
/// 转发，协议细节归 manager/session。返回 `{"content": <string>}`；类文件是
/// 单个文本（远小于 2MB IPC 红线），无需分片。
#[tauri::command]
pub async fn lsp_read_class_file_contents(
    project_path: String,
    language_id: String,
    uri: String,
    state: State<'_, AppStateWrapper>,
) -> Result<Value, AppError> {
    if !is_jdt_class_uri(&uri)
        || !state
            .lsp_manager
            .is_preauthorized(&project_path, &language_id, &uri)
    {
        log::debug!(
            "[preauth] deny jdt project={} language={} uri={}",
            project_path,
            language_id,
            uri
        );
        return Err(AppError::InvalidInput(
            "uri is not a pre-authorized jdt class-file target".to_string(),
        ));
    }

    let response = state
        .lsp_manager
        .send_request_async(
            &project_path,
            &language_id,
            JDT_CLASS_FILE_CONTENTS_METHOD,
            serde_json::json!({ "uri": &uri }),
            false,
        )
        .await?;

    // jdtls 的 ClassfileContentHandler 响应为字符串（源码或反编译文本）；
    // null / 结构异常一律映射为 LSP 错误，前端按跳转失败提示。
    match response.as_str() {
        Some(content) => Ok(serde_json::json!({ "content": content })),
        None => Err(AppError::Lsp(format!(
            "jdtls returned no class-file content for {uri}"
        ))),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn navigation_response_file_content_is_plain_text() {
        let resp = navigation_response(
            "textDocument/definition",
            serde_json::json!([{ "uri": "file:///repo/src/lib.rs" }]),
            Some(crate::common::types::FileContent {
                path: "/repo/src/lib.rs".into(),
                content: "pub fn target() {}\n".into(),
                size: 19,
                is_binary: false,
            }),
        )
        .expect("encode");
        assert_eq!(
            resp["fileContent"],
            serde_json::Value::String("pub fn target() {}\n".into()),
            "fileContent 必须是纯文本字符串而非 FileContent 对象（对象会让 CodeMirror 渲染崩溃）"
        );
        assert_eq!(
            resp["lspResult"],
            serde_json::json!([{ "uri": "file:///repo/src/lib.rs" }])
        );
    }

    #[test]
    fn navigation_response_without_target_is_null() {
        let resp = navigation_response("textDocument/definition", serde_json::json!([]), None)
            .expect("encode");
        assert!(
            resp["fileContent"].is_null(),
            "无预读目标时 fileContent 必须为 null 而非缺失或对象"
        );
        assert_eq!(resp["lspResult"], serde_json::json!([]));
    }

    /// 跳转目标 uri 的归一：`Location` / `LocationLink` 两种形态都要记账（否则项目外
    /// 实现目标读不到 = 静默失败），单对象 / 数组 / `null` 三种容器形态都要收。
    #[test]
    fn navigation_target_uris_cover_location_and_location_link_shapes() {
        let range = serde_json::json!({
            "start": { "line": 0, "character": 0 },
            "end": { "line": 0, "character": 6 },
        });
        let locations = serde_json::json!([
            { "uri": "file:///deps/a.go", "range": range },
            {
                "targetUri": "file:///deps/b.go",
                "targetRange": range,
                "targetSelectionRange": range,
            }
        ]);
        assert_eq!(
            navigation_target_uris(&locations),
            vec!["file:///deps/a.go", "file:///deps/b.go"]
        );

        // 单个 Location（规范允许非数组）与空结果。
        assert_eq!(
            navigation_target_uris(&serde_json::json!({
                "uri": "file:///deps/one.go",
                "range": range,
            })),
            vec!["file:///deps/one.go"]
        );
        assert!(navigation_target_uris(&serde_json::json!(null)).is_empty());
        assert!(navigation_target_uris(&serde_json::json!([])).is_empty());
    }

    /// jdt:// 虚拟目标不得被当成路径读盘（无谓错误日志），且无目标时直接 `None`。
    #[tokio::test]
    async fn preload_navigation_target_skips_jdt_and_empty_results() {
        let jdt = serde_json::json!([{
            "uri": "jdt://contents/java.base/java.lang/String.class?=p1/=src/Main.java",
            "range": {
                "start": { "line": 0, "character": 0 },
                "end": { "line": 0, "character": 6 },
            }
        }]);
        let local = crate::common::executor::factory::ExecTarget::Local;
        assert!(preload_navigation_target(&jdt, &local).await.is_none());
        assert!(preload_navigation_target(&serde_json::json!([]), &local)
            .await
            .is_none());
    }

    /// 红线 4：跳转响应经**共享出口**过字节预算 —— definition 与 implementation 同一道门，
    /// 新增跳转方法不可能绕开（与 `lsp_transport` 的 `transport_response` 同构）。
    #[test]
    fn navigation_response_rejects_payloads_over_the_ipc_budget() {
        let huge = serde_json::json!([{
            "uri": format!("file:///{}", "x".repeat(2 * 1024 * 1024)),
        }]);
        let err = navigation_response("textDocument/implementation", huge, None)
            .expect_err("超过 2 MiB 必须明确失败，而不是截断后返回半个结果");
        assert!(
            err.to_string().contains("IPC budget"),
            "错误文案必须点明预算（实际：{err}）"
        );
    }

    /// 原样转发的 references 响应同样过红线 4 字节预算（超限直接失败、不截断）。
    #[test]
    fn raw_response_bytes_gate_rejects_payloads_over_the_ipc_budget() {
        let huge = serde_json::json!([{
            "uri": format!("file:///{}", "x".repeat(2 * 1024 * 1024)),
        }]);
        let err = enforce_raw_response_bytes("textDocument/references", &huge)
            .expect_err("超过 2 MiB 必须失败");
        assert!(err.to_string().contains("IPC budget"));

        let ok = serde_json::json!([]);
        enforce_raw_response_bytes("textDocument/references", &ok).expect("空响应放行");
    }

    /// 授权命中 → 可读（PRD AC 的另一侧；只钉「未命中被拒」等于只验了一半）。
    /// 同一用例里先拒后放，顺序本身就是语义：记账是唯一的放行凭据。
    #[tokio::test]
    async fn preauthorized_target_is_readable_only_after_recording() {
        let dir = tempfile::tempdir().expect("tempdir");
        let path = dir.path().join("impl.rs");
        std::fs::write(&path, "fn greet() {}\n").expect("write fixture");
        let uri = format!("file://{}", path.display());

        let manager = crate::lsp::manager::LspManager::new_default();

        match read_preauthorized_target(&manager, "/p", "rust", &uri).await {
            Ok(_) => panic!("未记账的 uri 必须被拒"),
            Err(err) => assert!(
                err.to_string().contains("pre-authorized"),
                "拒绝文案必须说明授权语义（实际：{err}）"
            ),
        }

        manager.record_navigation_targets("/p", "rust", std::slice::from_ref(&uri));
        let content = read_preauthorized_target(&manager, "/p", "rust", &uri)
            .await
            .expect("记账后项目外目标必须可读");
        assert_eq!(content.content, "fn greet() {}\n");
    }

    #[test]
    fn jdt_class_uri_gate_requires_full_jdt_scheme() {
        // jdtls definition 目标（JDK / 依赖符号）的典型形态
        assert!(is_jdt_class_uri(
            "jdt://contents/java.base/java.lang/System.class?=p1/=src/Main.java"
        ));
        // file:// 与裸路径不是类文件 uri，必须走常规预读/预授权通道
        assert!(!is_jdt_class_uri("file:///repo/src/lib.rs"));
        assert!(!is_jdt_class_uri("/repo/src/lib.rs"));
        assert!(!is_jdt_class_uri(""));
        // 少一杠的近似 scheme 不匹配（门控只认完整 jdt:// 前缀）
        assert!(!is_jdt_class_uri("jdt:/contents/java.base/System.class"));
    }

    /// 全量同步：`contentChanges` 无 `range` ⇒ 文本可信（登记表可以替换）。
    #[test]
    fn did_change_full_text_detects_full_sync() {
        let params = serde_json::json!({
            "textDocument": { "uri": "file:///a.rs", "version": 2 },
            "contentChanges": [{ "text": "fn main() {}\n" }],
        });
        assert_eq!(did_change_full_text(&params), Some("fn main() {}\n"));
    }

    /// 增量同步（带 `range`）：后端重建不出全文 ⇒ `None`（只推版本，不伪造文本）。
    #[test]
    fn did_change_full_text_is_none_for_incremental() {
        let params = serde_json::json!({
            "textDocument": { "uri": "file:///a.rs", "version": 3 },
            "contentChanges": [{
                "range": {
                    "start": { "line": 0, "character": 3 },
                    "end": { "line": 0, "character": 6 },
                },
                "text": "foo",
            }],
        });
        assert_eq!(did_change_full_text(&params), None);

        // 混合（一条有 range、一条无）：整体按增量处理 —— 只推版本。
        let mixed = serde_json::json!({
            "contentChanges": [
                { "range": { "start": {}, "end": {} }, "text": "x" },
                { "text": "y" },
            ],
        });
        assert_eq!(did_change_full_text(&mixed), None);
    }

    /// 畸形 / 空载荷不得被当成「全文为空」：返回 `None`（文本保持旧值）。
    #[test]
    fn did_change_full_text_is_none_for_malformed_payloads() {
        assert_eq!(did_change_full_text(&serde_json::json!({})), None);
        assert_eq!(
            did_change_full_text(&serde_json::json!({ "contentChanges": [] })),
            None
        );
        assert_eq!(
            did_change_full_text(&serde_json::json!({ "contentChanges": [{ "rangeLength": 1 }] })),
            None
        );
        assert_eq!(
            did_change_full_text(&serde_json::json!({ "contentChanges": "nope" })),
            None
        );
    }

    #[test]
    fn jdt_class_file_contents_method_name() {
        assert_eq!(
            JDT_CLASS_FILE_CONTENTS_METHOD, "java/classFileContents",
            "服务端路由的类内容请求是 java/classFileContents（JDTLanguageServer 字符串表实测）"
        );
    }
}

/// 下载并校验 **java-debug 插件 bundle**（JDTLS 后端 B' 的前置）。
///
/// 幂等：已就绪（存在且结构合法）直接返回路径；否则从 pin 的 Maven Central 坐标下载，
/// 比对官方 `.sha256` 后原子落盘，再做结构性校验。返回最终 jar 的**绝对路径**。
///
/// 为什么是独立命令而不是塞进 `debug_java_start`：能力探测必须**不阻塞** IPC（design
/// §2.5），而首次下载 2.9 MB 需要数秒；由前端在需要时单独调用，下载完成后重启该项目的
/// Java 语言服务器会话即生效（`bundles` 在会话创建时求值 —— 见 `LspPlugin
/// ::initialization_options_provider`）。
#[tauri::command]
pub async fn java_debug_ensure_bundle() -> Result<String, AppError> {
    let path = tokio::task::spawn_blocking(crate::lsp::ensure_bundle_blocking)
        .await
        .map_err(|e| AppError::Lsp(format!("bundle download task failed: {e}")))?
        .map_err(AppError::Lsp)?;
    Ok(path.to_string_lossy().to_string())
}
