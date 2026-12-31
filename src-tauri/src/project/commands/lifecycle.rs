//! Commands for project creation, deletion, lookup, and Git refresh.

use crate::common::runtime::run_blocking_result;
use crate::lsp::LspManager;
use crate::project::types::{GitInfo, Project};
use crate::{AppError, AppStateWrapper};
use std::path::PathBuf;
use std::sync::Arc;
use tauri::{Manager, State};

/// Adds a new local project to the project list.
#[tauri::command]
pub fn add_project(
    path: String,
    agent_id: Option<String>,
    ide: Option<String>,
    avatar_color: Option<String>,
    state: State<AppStateWrapper>,
) -> Result<Project, AppError> {
    let project = state
        .project_manager
        .lock()
        .map_err(AppError::from)?
        .add_project(PathBuf::from(path), agent_id, ide, avatar_color)
        .map_err(AppError::from)?;

    // 不自动挂 watcher —— 由 set_active_project 显式激活时挂载
    Ok(project)
}

/// 删除项目时的 LSP 拆除段。
///
/// 唯一的关闭入口 `LspManager::close_sessions_for_project` 已经包含三件事
/// （逐会话 `shutdown`/`exit` 序列 + `profiles.remove` + 诊断键 `evict_project`）——
/// 此处**不得**再拼一遍，否则关闭序列会出现第二个实现（红线：单一收口点）。
///
/// 路径由调用方在删除**之前**取好：会话身份键是 `project_path:language`，
/// 项目记录一旦删除就无从还原。
pub(super) fn detach_project_lsp(lsp_manager: &Arc<LspManager>, project_path: Option<&str>) {
    if let Some(path) = project_path {
        lsp_manager.close_sessions_for_project(path);
    }
}

/// Removes a project and its associated terminal/watcher resources.
#[tauri::command]
pub fn remove_project(
    project_id: String,
    state: State<AppStateWrapper>,
    app_handle: tauri::AppHandle,
) -> Result<(), AppError> {
    // 删前取项目路径：LSP 会话的身份键是 `project_path:language`（不是 project_id），
    // 删除后 manager 里已无该 id，路径就取不回来了。
    let project_path = {
        let mut pm = state.project_manager.lock().map_err(AppError::from)?;
        let path = pm
            .get_project(&project_id)
            .map(|p| p.path.to_string_lossy().to_string());
        pm.remove_project(&project_id);
        path
    };

    // 拆除单一入口：走 router 按 owner 路由（与终端 tab 关闭同一拆道）。
    state
        .terminal_router
        .close_session(&project_id, Some(&app_handle));
    state.watcher_manager.unwatch_project(&project_id);
    // LSP 与它们同段拆除：不拆的话 jdtls JVM / rust-analyzer 会活到应用退出，
    // 同路径重新添加时还会因 `is_alive` 复用旧进程（旧 exec target、旧会话根）。
    detach_project_lsp(&state.lsp_manager, project_path.as_deref());

    // 若被删的是激活项目，清空 active_project_id（前端 useLocalProjects 会选出下一个并触发 set_active_project）
    if let Ok(mut active) = state.active_project_id.lock() {
        if active.as_deref() == Some(project_id.as_str()) {
            *active = None;
        }
    }

    Ok(())
}

/// Returns all managed projects.
#[tauri::command]
pub fn list_projects(state: State<AppStateWrapper>) -> Result<Vec<Project>, AppError> {
    state
        .project_manager
        .lock()
        .map_err(AppError::from)
        .map(|pm| pm.list_projects())
}

/// Returns a single project by ID.
#[tauri::command]
pub fn get_project(project_id: String, state: State<AppStateWrapper>) -> Result<Project, AppError> {
    state
        .project_manager
        .lock()
        .map_err(AppError::from)?
        .get_project(&project_id)
        .cloned()
        .ok_or_else(|| AppError::NotFound(format!("Project not found: {}", project_id)))
}

/// Refreshes Git info for a project and returns the updated data.
///
/// 重 IO（libgit2 仓库打开 + 分支/worktree 枚举）走阻塞池，避免占用 Tauri 主线程
/// （A1 主线程阻塞审计：同步命令期间窗口事件/IPC 全部排队）。
#[tauri::command]
pub async fn refresh_git_info(
    project_id: String,
    app: tauri::AppHandle,
) -> Result<GitInfo, AppError> {
    run_blocking_result(move || {
        let state = app.state::<AppStateWrapper>();
        let mut manager = state.project_manager.lock().map_err(AppError::from)?;
        manager
            .refresh_git_info(&project_id)
            .map_err(AppError::from)?;
        manager
            .get_project(&project_id)
            .and_then(|p| p.git_info.clone())
            .ok_or_else(|| AppError::NotFound(format!("Project not found: {}", project_id)))
    })
    .await
}
