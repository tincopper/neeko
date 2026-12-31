//! 标签组 → Agent / 项目技能目录的同步与卸载。
//!
//! 只做命令层（红线 6）：参数接收 → 校验 → 取 `State` → 调度 `service` → `map_err`。
//! 业务编排在 [`crate::library::skill::service`]（`commands/sync_service.rs`）。

use std::sync::Arc;

use tauri::State;

use crate::library::skill::service::{
    apply_project_skills, sync_tag_group_cmd as sync_tag_group_cmd_service,
    unsync_tag_group_cmd as unsync_tag_group_cmd_service,
};
use crate::library::LibraryStore;
use crate::AppError;

/// Deploy all skills in a tag group to agent skill directories.
///
/// Sync strategy: **install only** (symlink/copy). Does not remove other skills.
/// Targets come from enabled agents' `skill_path` (aligned with AgentManager).
#[tauri::command]
pub async fn sync_tag_group_cmd(
    tag_group_id: String,
    state: State<'_, crate::AppStateWrapper>,
) -> Result<(), AppError> {
    sync_tag_group_cmd_service(tag_group_id, state.inner()).await
}

/// Apply all tag groups bound to a project: incremental install into **project-local**
/// agent skill dirs (never global `~/.agent/skills`).
///
/// Target agents:
/// 1. The project's `selected_agent` when set and project-capable
/// 2. Otherwise no disk install (bindings remain declarative only)
///
/// Install-only: skills not in the binding are left untouched on disk.
#[tauri::command]
pub async fn apply_project_skills_cmd(
    project_id: String,
    state: State<'_, crate::AppStateWrapper>,
) -> Result<(), AppError> {
    apply_project_skills(state.inner(), project_id).await
}

/// Remove all deployed skill targets for a tag group.
#[tauri::command]
pub async fn unsync_tag_group_cmd(
    tag_group_id: String,
    store: State<'_, Arc<LibraryStore>>,
) -> Result<(), AppError> {
    unsync_tag_group_cmd_service(tag_group_id, store.inner().clone()).await
}
