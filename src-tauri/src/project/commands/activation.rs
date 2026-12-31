//! Commands for active project and project-level language selection.

use crate::common::runtime::{run_blocking, run_blocking_result};
use crate::{AppError, AppStateWrapper};
use tauri::State;

/// Sets the active project, managing watchers and LSP profiles.
#[tauri::command]
pub async fn set_active_project(
    project_id: String,
    state: State<'_, AppStateWrapper>,
) -> Result<(), AppError> {
    // 与当前 active 比对，相同则 no-op（避免重复 unwatch/watch 抖动）
    let current = state
        .active_project_id
        .lock()
        .map_err(AppError::from)?
        .clone();
    if current.as_deref() == Some(project_id.as_str()) {
        return Ok(());
    }

    // 校验新 id 存在于 project_manager；同时取出旧项目 path（LSP 回收用）
    let (new_path, old_path) = {
        let pm = state.project_manager.lock().map_err(AppError::from)?;
        let new_path = pm
            .get_project(&project_id)
            .ok_or_else(|| AppError::NotFound(format!("Project not found: {}", project_id)))?
            .path
            .clone();
        let old_path = current
            .as_ref()
            .and_then(|id| pm.get_project(id).map(|p| p.path.clone()));
        (new_path, old_path)
    };

    // 释放旧激活项目的挂载：drop notify watcher（递归反注册）可能短暂阻塞 → run_blocking
    // 隔离（红线 3），与挂载侧 reconcile_mounted 对称。（remove_project / change_project_path 是
    // 同步命令，不跑在 Tokio worker 上，其直调是合法的。）
    if let Some(old_id) = current.as_deref() {
        let manager = state.watcher_manager.clone();
        let old_id = old_id.to_string();
        let _ = run_blocking(move || manager.unwatch_project(&old_id)).await;
    }

    // 这里**不**挂新项目的 watcher：挂载的唯一发起点是前端 `useVisibleWorkspaces`
    // （反应 `(activeProjectId, 激活 worktree)` → `set_visible_workspaces`），旧项目已在上一步
    // `unwatch_project` 释放。以前在命令层按项目预挂主仓单元，等于给「谁在看」加了第二个
    // 发起点：切到带激活 worktree 的项目时，先挂主仓再被前端改挂 worktree，中间那份主仓
    // 快照既没人看也白跑一次 git status（2026-09-28 隔离实例日志实测到 already watched 告警）。

    // 更新 active_project_id
    *state.active_project_id.lock().map_err(AppError::from)? = Some(project_id.clone());

    // 激活项目必须落盘：点一次项目就是「下次启动回到这里」的意图。
    //
    // 以前这里只改内存，`sessions.json` 要等别的动作（加项目 / 选 worktree / 拖侧栏）
    // 顺带 `save_session` 才更新 —— 于是「重启后还要重新点一次项目」。写入走「保留其它
    // 会话字段」的合并路径：整份重建会把 worktree 状态 / 侧栏宽度一起清掉。
    //
    // 失败只降级（记 warn）：激活态在内存里已经生效，让一次磁盘故障把切换项目变成
    // 失败会更糟。
    let storage = state.storage_manager.clone();
    let projects = state
        .project_manager
        .lock()
        .map_err(AppError::from)?
        .list_projects();
    let persisted_id = project_id.clone();
    if let Err(e) = run_blocking_result(move || {
        storage
            .save_session_from_client(&projects, Some(persisted_id), None, None)
            .map_err(AppError::from)
    })
    .await
    {
        log::warn!("[project] failed to persist the active project: {e}");
    }

    // LSP: schedule 30min stop for previous project; detect + soft-warm profile for new
    let new_path_str = new_path.to_string_lossy().to_string();
    if let Some(old) = old_path {
        let old_str = old.to_string_lossy().to_string();
        if old_str != new_path_str {
            state.lsp_manager.schedule_deactivate(old_str);
        }
    }
    let (primary_override, exec_target) = {
        let pm = state.project_manager.lock().map_err(AppError::from)?;
        let project = pm
            .get_project(&project_id)
            .ok_or_else(|| AppError::NotFound(format!("Project not found: {}", project_id)))?;
        (
            project.primary_language.clone(),
            project.environment.to_exec_target(),
        )
    };
    state
        .lsp_manager
        .set_project_exec_target(&new_path_str, exec_target);
    let _profile = state
        .lsp_manager
        .activate_project(&new_path_str, primary_override.as_deref());

    Ok(())
}

/// Sets project-level primary LSP language override (None = auto from root markers).
#[tauri::command]
pub fn set_project_primary_language(
    project_id: String,
    language: Option<String>,
    state: State<AppStateWrapper>,
) -> Result<(), AppError> {
    let path = {
        let mut pm = state.project_manager.lock().map_err(AppError::from)?;
        pm.set_primary_language(&project_id, language);
        pm.get_project(&project_id)
            .map(|p| p.path.to_string_lossy().to_string())
    };
    // Re-detect profile so soft-warm / StatusBar pick up the new primary immediately
    // when this is the active project.
    if let Some(path) = path {
        let active = state.active_project_id.lock().ok().and_then(|g| g.clone());
        if active.as_deref() == Some(project_id.as_str()) {
            let override_lang = state.project_manager.lock().ok().and_then(|pm| {
                pm.get_project(&project_id)
                    .and_then(|p| p.primary_language.clone())
            });
            let _ = state
                .lsp_manager
                .activate_project(&path, override_lang.as_deref());
        }
    }
    Ok(())
}

/// Returns the currently active project ID, if any.
#[tauri::command]
#[must_use]
pub fn get_active_project(state: State<AppStateWrapper>) -> Option<String> {
    state.active_project_id.lock().ok().and_then(|g| g.clone())
}
