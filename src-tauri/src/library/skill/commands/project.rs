//! 项目 ↔ 标签组绑定，以及项目级计数查询。
//!
//! 只做命令层（红线 6）：参数接收 → 校验 → 取 `State` → 调度 `service` → `map_err`。
//! 业务编排在 [`crate::library::skill::service`]（`commands/project_binding_service.rs`）。

use std::sync::Arc;

use tauri::State;

use crate::library::skill::dto::{ProjectSkillCountDto, ProjectTagGroupCountDto, TagGroupDtoOut};
use crate::library::skill::service::{
    add_project_tag_group_cmd as add_project_tag_group_cmd_service,
    get_all_project_skill_counts as get_all_project_skill_counts_service,
    get_all_project_tag_group_counts as get_all_project_tag_group_counts_service,
    get_project_tag_groups_cmd as get_project_tag_groups_cmd_service,
    remove_project_tag_group_cmd as remove_project_tag_group_cmd_service,
    set_project_tag_groups_cmd as set_project_tag_groups_cmd_service,
};
use crate::library::LibraryStore;
use crate::AppError;

/// Get tag groups bound to a specific project.
#[tauri::command]
pub async fn get_project_tag_groups_cmd(
    project_id: String,
    store: State<'_, Arc<LibraryStore>>,
) -> Result<Vec<TagGroupDtoOut>, AppError> {
    get_project_tag_groups_cmd_service(project_id, store.inner().clone()).await
}

/// Set which tag groups are bound to a project.
///
/// When `project_path` is provided, orphaned skills (present in old bindings
/// but not in new) are removed from project agent directories and their target
/// records are deleted.
#[tauri::command]
pub async fn set_project_tag_groups_cmd(
    project_id: String,
    tag_group_ids: Vec<String>,
    project_path: Option<String>,
    state: State<'_, crate::AppStateWrapper>,
) -> Result<(), AppError> {
    set_project_tag_groups_cmd_service(project_id, tag_group_ids, project_path, state.inner()).await
}

/// Bind a tag group to a project.
#[tauri::command]
pub async fn add_project_tag_group_cmd(
    project_id: String,
    tag_group_id: String,
    store: State<'_, Arc<LibraryStore>>,
) -> Result<(), AppError> {
    add_project_tag_group_cmd_service(project_id, tag_group_id, store.inner().clone()).await
}

/// Remove a tag group binding from a project.
#[tauri::command]
pub async fn remove_project_tag_group_cmd(
    project_id: String,
    tag_group_id: String,
    store: State<'_, Arc<LibraryStore>>,
) -> Result<(), AppError> {
    remove_project_tag_group_cmd_service(project_id, tag_group_id, store.inner().clone()).await
}

/// Get bound tag-group counts for all projects that have at least one binding.
#[tauri::command]
pub async fn get_all_project_tag_group_counts(
    store: State<'_, Arc<LibraryStore>>,
) -> Result<Vec<ProjectTagGroupCountDto>, AppError> {
    get_all_project_tag_group_counts_service(store.inner().clone()).await
}

/// Get total project-local skill counts for all loaded projects.
#[tauri::command]
pub async fn get_all_project_skill_counts(
    state: State<'_, crate::AppStateWrapper>,
) -> Result<Vec<ProjectSkillCountDto>, AppError> {
    get_all_project_skill_counts_service(state.inner()).await
}
