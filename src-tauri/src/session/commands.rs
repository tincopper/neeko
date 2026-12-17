//! Tauri commands for session and config persistence.

use crate::common::runtime::run_blocking_result;
use crate::session::types::SessionStore;
use crate::AppError;
use crate::AppStateWrapper;
use tauri::{Manager, State};

/// Persists user configuration and syncs LSP settings.
#[tauri::command]
pub async fn save_config(
    config: serde_json::Value,
    app: tauri::AppHandle,
    state: State<'_, AppStateWrapper>,
) -> Result<(), AppError> {
    // 磁盘 JSON 写入（整份覆盖）隔离到阻塞池；随后内存态设置应用与菜单同步保持轻量。
    let storage = state.storage_manager.clone();
    let disk_config = config.clone();
    run_blocking_result(move || storage.save_config(&disk_config).map_err(AppError::from)).await?;
    // Keep LSP registry / policies in sync with config.lsp
    state.lsp_manager.apply_settings_from_json(&config);
    // View 菜单 DevTools 项 enabled 状态即时同步（无需重启）
    crate::app_menu::sync_devtools_menu_item(&app, crate::app_menu::is_devtools_enabled(&config));
    Ok(())
}

/// Loads user configuration from disk.
#[tauri::command]
pub async fn load_config(state: State<'_, AppStateWrapper>) -> Result<serde_json::Value, AppError> {
    let storage = state.storage_manager.clone();
    run_blocking_result(move || storage.load_config().map_err(AppError::from)).await
}

/// Persists the current project list and sidebar state as a session.
#[tauri::command]
pub async fn save_session(
    sidebar_width: Option<u32>,
    worktree_state: Option<std::collections::HashMap<String, String>>,
    app: tauri::AppHandle,
) -> Result<(), AppError> {
    run_blocking_result(move || {
        let state = app.state::<AppStateWrapper>();
        let projects = state
            .project_manager
            .lock()
            .map_err(AppError::from)?
            .list_projects();

        let active_id = state
            .active_project_id
            .lock()
            .map_err(AppError::from)?
            .clone();

        let mut session = state
            .storage_manager
            .create_session_from_projects(&projects, sidebar_width);
        session.active_project_id = active_id;
        if let Some(wt) = worktree_state {
            session.worktree_state = wt;
        }
        state
            .storage_manager
            .save_session(&session)
            .map_err(AppError::from)
    })
    .await
}

/// Loads the saved session from disk.
#[tauri::command]
pub async fn load_session(state: State<'_, AppStateWrapper>) -> Result<SessionStore, AppError> {
    let storage = state.storage_manager.clone();
    run_blocking_result(move || storage.load_session().map_err(AppError::from)).await
}

/// Returns the config directory path as a string.
#[tauri::command]
#[must_use]
pub fn get_config_dir(state: State<AppStateWrapper>) -> String {
    state
        .storage_manager
        .get_config_dir()
        .to_string_lossy()
        .to_string()
}

/// Returns a greeting message for the given name.
#[tauri::command]
#[must_use]
pub fn greet(name: &str) -> String {
    format!("Hello, {}! Welcome to Neeko!", name)
}

/// Persists VCS settings for a specific project.
#[tauri::command]
pub fn save_vcs_settings_command(
    project_id: String,
    settings: serde_json::Value,
    state: State<AppStateWrapper>,
) -> Result<(), AppError> {
    state
        .storage_manager
        .save_vcs_settings(&project_id, &settings)
        .map_err(AppError::from)
}

/// Loads VCS settings for a specific project.
#[tauri::command]
pub fn load_vcs_settings_command(
    project_id: String,
    state: State<AppStateWrapper>,
) -> Result<serde_json::Value, AppError> {
    state
        .storage_manager
        .load_vcs_settings(&project_id)
        .map_err(AppError::from)
}
