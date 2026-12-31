//! LSP 会话生命周期、核心请求与文档持有命令。

use std::sync::Arc;

use serde_json::Value;
use tauri::State;

use crate::common::runtime::run_blocking_result;
use crate::lsp::types::{enforce_response_bytes, LspSessionInfo};
use crate::AppError;
use crate::AppStateWrapper;

use super::transport::text_document_uri;

/// Resolve project execution environment and record it on the LSP manager
/// before any session spawn / binary check.
pub(super) fn bind_project_exec_target(
    state: &AppStateWrapper,
    project_path: &str,
) -> Result<(), AppError> {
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
pub(super) async fn ensure_session_async(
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
