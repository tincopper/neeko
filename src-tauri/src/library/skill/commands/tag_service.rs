//! 标签组 CRUD、组内成员维护与「技能 ↔ 工具」开关的服务实现。
//!
//! 命令层只保留参数接收与调度（红线 6）。

use std::sync::Arc;

use crate::common::runtime::run_blocking_result;
use crate::library::skill::dto::{skill_to_dto, ManagedSkillDtoOut, TagGroupDtoOut};
use crate::library::skill::types::TagGroupRecord;
use crate::library::LibraryStore;
use crate::AppError;

use super::enrich_skill_description;

/// Get all tag groups with skill counts.
pub(in crate::library::skill) async fn get_tag_groups(
    store: Arc<LibraryStore>,
) -> Result<Vec<TagGroupDtoOut>, AppError> {
    run_blocking_result(move || {
        let groups = store.get_all_tag_groups().map_err(AppError::from)?;
        Ok(groups
            .into_iter()
            .map(|g| {
                let count = store.count_skills_for_tag_group(&g.id).unwrap_or(0);
                TagGroupDtoOut {
                    id: g.id,
                    name: g.name,
                    description: g.description,
                    icon: g.icon,
                    sort_order: g.sort_order,
                    skill_count: count,
                    created_at: g.created_at,
                    updated_at: g.updated_at,
                }
            })
            .collect())
    })
    .await
}

/// Create a new tag group.
pub(in crate::library::skill) async fn create_tag_group(
    name: String,
    description: Option<String>,
    icon: Option<String>,
    store: Arc<LibraryStore>,
) -> Result<TagGroupDtoOut, AppError> {
    run_blocking_result(move || {
        let now = chrono::Utc::now().timestamp_millis();
        let id = uuid::Uuid::new_v4().to_string();
        let tg = TagGroupRecord {
            id: id.clone(),
            name: name.clone(),
            description: description.clone(),
            icon: icon.clone(),
            sort_order: 999,
            created_at: now,
            updated_at: now,
        };
        store.insert_tag_group(&tg).map_err(AppError::from)?;
        Ok(TagGroupDtoOut {
            id,
            name,
            description,
            icon,
            sort_order: 999,
            skill_count: 0,
            created_at: now,
            updated_at: now,
        })
    })
    .await
}

/// Delete a tag group by ID.
pub(in crate::library::skill) async fn delete_tag_group_cmd(
    id: String,
    store: Arc<LibraryStore>,
) -> Result<(), AppError> {
    run_blocking_result(move || store.delete_tag_group(&id).map_err(AppError::from)).await
}

/// Update a tag group's name, description, and icon.
pub(in crate::library::skill) async fn update_tag_group_cmd(
    id: String,
    name: String,
    description: Option<String>,
    icon: Option<String>,
    store: Arc<LibraryStore>,
) -> Result<(), AppError> {
    run_blocking_result(move || {
        store
            .update_tag_group(&id, &name, description.as_deref(), icon.as_deref())
            .map_err(AppError::from)
    })
    .await
}

/// Reorder tag groups by providing a sorted list of IDs.
pub(in crate::library::skill) async fn reorder_tag_groups_cmd(
    ids: Vec<String>,
    store: Arc<LibraryStore>,
) -> Result<(), AppError> {
    run_blocking_result(move || store.reorder_tag_groups(&ids).map_err(AppError::from)).await
}

/// Add a skill to a tag group.
pub(in crate::library::skill) async fn add_skill_to_tag_group_cmd(
    tag_group_id: String,
    skill_id: String,
    store: Arc<LibraryStore>,
) -> Result<(), AppError> {
    run_blocking_result(move || {
        store
            .add_skill_to_tag_group(&tag_group_id, &skill_id)
            .map_err(AppError::from)
    })
    .await
}

/// Remove a skill from a tag group.
pub(in crate::library::skill) async fn remove_skill_from_tag_group_cmd(
    tag_group_id: String,
    skill_id: String,
    store: Arc<LibraryStore>,
) -> Result<(), AppError> {
    run_blocking_result(move || {
        store
            .remove_skill_from_tag_group(&tag_group_id, &skill_id)
            .map_err(AppError::from)
    })
    .await
}

/// Get all skills belonging to a tag group.
pub(in crate::library::skill) async fn get_skills_for_tag_group_cmd(
    tag_group_id: String,
    store: Arc<LibraryStore>,
) -> Result<Vec<ManagedSkillDtoOut>, AppError> {
    run_blocking_result(move || {
        let skills = store
            .get_skills_for_tag_group(&tag_group_id)
            .map_err(AppError::from)?;
        let tags_map = store.get_tags_map().map_err(AppError::from)?;
        Ok(skills
            .into_iter()
            .map(|s| {
                let s = enrich_skill_description(&store, s);
                let tags = tags_map.get(&s.id).cloned().unwrap_or_default();
                skill_to_dto(s, tags)
            })
            .collect())
    })
    .await
}

/// Get all unique tag names across all skills.
pub(in crate::library::skill) async fn get_all_tags_cmd(
    store: Arc<LibraryStore>,
) -> Result<Vec<String>, AppError> {
    run_blocking_result(move || store.get_all_tags().map_err(AppError::from)).await
}

/// Set tags for a specific skill.
pub(in crate::library::skill) async fn set_skill_tags_cmd(
    skill_id: String,
    tags: Vec<String>,
    store: Arc<LibraryStore>,
) -> Result<(), AppError> {
    run_blocking_result(move || {
        store
            .set_tags_for_skill(&skill_id, &tags)
            .map_err(AppError::from)
    })
    .await
}

/// Enable or disable a tool for a skill within a tag group.
pub(in crate::library::skill) async fn set_skill_tool_toggle_cmd(
    tag_group_id: String,
    skill_id: String,
    tool: String,
    enabled: bool,
    store: Arc<LibraryStore>,
) -> Result<(), AppError> {
    run_blocking_result(move || {
        store
            .set_tag_group_skill_tool_enabled(&tag_group_id, &skill_id, &tool, enabled)
            .map_err(AppError::from)
    })
    .await
}
