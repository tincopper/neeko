//! LSP 扩展表、设置应用与语言解析命令。

use tauri::State;

use crate::AppError;
use crate::AppStateWrapper;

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
