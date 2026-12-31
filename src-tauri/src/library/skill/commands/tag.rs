//! 标签组 CRUD、组内成员维护与「技能 ↔ 工具」开关。
//!
//! 只做命令层（红线 6）：参数接收 → 校验 → 取 `State` → 调度 `service` → `map_err`。
//! 业务编排在 [`crate::library::skill::service`]（`commands/tag_service.rs`）。

use std::sync::Arc;

use tauri::State;

use crate::library::skill::dto::{ManagedSkillDtoOut, TagGroupDtoOut};
use crate::library::skill::service::{
    add_skill_to_tag_group_cmd as add_skill_to_tag_group_cmd_service,
    create_tag_group as create_tag_group_service,
    delete_tag_group_cmd as delete_tag_group_cmd_service,
    get_all_tags_cmd as get_all_tags_cmd_service,
    get_skills_for_tag_group_cmd as get_skills_for_tag_group_cmd_service,
    get_tag_groups as get_tag_groups_service,
    remove_skill_from_tag_group_cmd as remove_skill_from_tag_group_cmd_service,
    reorder_tag_groups_cmd as reorder_tag_groups_cmd_service,
    set_skill_tags_cmd as set_skill_tags_cmd_service,
    set_skill_tool_toggle_cmd as set_skill_tool_toggle_cmd_service,
    update_tag_group_cmd as update_tag_group_cmd_service,
};
use crate::library::LibraryStore;
use crate::AppError;

/// Get all tag groups with skill counts.
#[tauri::command]
pub async fn get_tag_groups(
    store: State<'_, Arc<LibraryStore>>,
) -> Result<Vec<TagGroupDtoOut>, AppError> {
    get_tag_groups_service(store.inner().clone()).await
}

/// Create a new tag group.
#[tauri::command]
pub async fn create_tag_group(
    name: String,
    description: Option<String>,
    icon: Option<String>,
    store: State<'_, Arc<LibraryStore>>,
) -> Result<TagGroupDtoOut, AppError> {
    create_tag_group_service(name, description, icon, store.inner().clone()).await
}

/// Delete a tag group by ID.
#[tauri::command]
pub async fn delete_tag_group_cmd(
    id: String,
    store: State<'_, Arc<LibraryStore>>,
) -> Result<(), AppError> {
    delete_tag_group_cmd_service(id, store.inner().clone()).await
}

/// Update a tag group's name, description, and icon.
#[tauri::command]
pub async fn update_tag_group_cmd(
    id: String,
    name: String,
    description: Option<String>,
    icon: Option<String>,
    store: State<'_, Arc<LibraryStore>>,
) -> Result<(), AppError> {
    update_tag_group_cmd_service(id, name, description, icon, store.inner().clone()).await
}

/// Reorder tag groups by providing a sorted list of IDs.
#[tauri::command]
pub async fn reorder_tag_groups_cmd(
    ids: Vec<String>,
    store: State<'_, Arc<LibraryStore>>,
) -> Result<(), AppError> {
    reorder_tag_groups_cmd_service(ids, store.inner().clone()).await
}

/// Add a skill to a tag group.
#[tauri::command]
pub async fn add_skill_to_tag_group_cmd(
    tag_group_id: String,
    skill_id: String,
    store: State<'_, Arc<LibraryStore>>,
) -> Result<(), AppError> {
    add_skill_to_tag_group_cmd_service(tag_group_id, skill_id, store.inner().clone()).await
}

/// Remove a skill from a tag group.
#[tauri::command]
pub async fn remove_skill_from_tag_group_cmd(
    tag_group_id: String,
    skill_id: String,
    store: State<'_, Arc<LibraryStore>>,
) -> Result<(), AppError> {
    remove_skill_from_tag_group_cmd_service(tag_group_id, skill_id, store.inner().clone()).await
}

/// Get all skills belonging to a tag group.
#[tauri::command]
pub async fn get_skills_for_tag_group_cmd(
    tag_group_id: String,
    store: State<'_, Arc<LibraryStore>>,
) -> Result<Vec<ManagedSkillDtoOut>, AppError> {
    get_skills_for_tag_group_cmd_service(tag_group_id, store.inner().clone()).await
}

/// Get all unique tag names across all skills.
#[tauri::command]
pub async fn get_all_tags_cmd(
    store: State<'_, Arc<LibraryStore>>,
) -> Result<Vec<String>, AppError> {
    get_all_tags_cmd_service(store.inner().clone()).await
}

/// Set tags for a specific skill.
#[tauri::command]
pub async fn set_skill_tags_cmd(
    skill_id: String,
    tags: Vec<String>,
    store: State<'_, Arc<LibraryStore>>,
) -> Result<(), AppError> {
    set_skill_tags_cmd_service(skill_id, tags, store.inner().clone()).await
}

/// Enable or disable a tool for a skill within a tag group.
#[tauri::command]
pub async fn set_skill_tool_toggle_cmd(
    tag_group_id: String,
    skill_id: String,
    tool: String,
    enabled: bool,
    store: State<'_, Arc<LibraryStore>>,
) -> Result<(), AppError> {
    set_skill_tool_toggle_cmd_service(tag_group_id, skill_id, tool, enabled, store.inner().clone())
        .await
}
