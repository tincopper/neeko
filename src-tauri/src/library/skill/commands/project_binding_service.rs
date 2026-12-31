//! 项目 ↔ 标签组绑定与项目级计数查询的服务实现。
//!
//! 命令层只保留参数接收与调度（红线 6）。
//! 与 [`super::project_service`]（项目内技能部署）分工：本文件负责标签组绑定与计数。

use std::sync::Arc;

use crate::common::runtime::run_blocking_result;
use crate::library::skill::dto::{ProjectSkillCountDto, ProjectTagGroupCountDto, TagGroupDtoOut};
use crate::library::skill::paths::{project_agent_skills_dir, project_tool_key};
use crate::library::LibraryStore;
use crate::{AppError, AppStateWrapper};

use super::collect_project_disk_skills;

/// Get tag groups bound to a specific project.
pub(in crate::library::skill) async fn get_project_tag_groups_cmd(
    project_id: String,
    store: Arc<LibraryStore>,
) -> Result<Vec<TagGroupDtoOut>, AppError> {
    run_blocking_result(move || {
        let tg_ids = store
            .get_project_tag_groups(&project_id)
            .map_err(AppError::from)?;
        let all_groups = store.get_all_tag_groups().map_err(AppError::from)?;
        Ok(all_groups
            .into_iter()
            .filter(|g| tg_ids.contains(&g.id))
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

/// Set which tag groups are bound to a project.
///
/// When `project_path` is provided, orphaned skills (present in old bindings
/// but not in new) are removed from project agent directories and their target
/// records are deleted.
pub(in crate::library::skill) async fn set_project_tag_groups_cmd(
    project_id: String,
    tag_group_ids: Vec<String>,
    project_path: Option<String>,
    state: &AppStateWrapper,
) -> Result<(), AppError> {
    let store = state.library_store.clone();
    let agent_info: Vec<(String, Option<String>)> = state
        .agent_manager
        .lock()
        .map_err(AppError::from)?
        .get_agents()
        .iter()
        .filter(|a| a.enabled)
        .map(|a| (a.id.clone(), a.skill_path.clone()))
        .collect();

    run_blocking_result(move || {
        // 1) Old tag group IDs before updating
        let old_group_ids: Vec<String> = store
            .get_project_tag_groups(&project_id)
            .unwrap_or_default();

        // 2) Skill IDs from old groups
        let mut old_skill_map: std::collections::HashMap<String, String> =
            std::collections::HashMap::new();
        for gid in &old_group_ids {
            if let Ok(skills) = store.get_skills_for_tag_group(gid) {
                for s in skills {
                    old_skill_map.entry(s.id.clone()).or_insert(s.name.clone());
                }
            }
        }

        // 3) Skill IDs from new groups
        let mut new_skill_ids: std::collections::HashSet<String> = std::collections::HashSet::new();
        for gid in &tag_group_ids {
            if let Ok(skills) = store.get_skills_for_tag_group(gid) {
                for s in skills {
                    new_skill_ids.insert(s.id.clone());
                }
            }
        }

        // 4) Orphaned = old - new
        let orphaned: Vec<(String, String)> = old_skill_map
            .into_iter()
            .filter(|(id, _)| !new_skill_ids.contains(id))
            .collect();

        // 5) Update DB declaration (atomic replace)
        store
            .set_project_tag_groups(&project_id, &tag_group_ids)
            .map_err(AppError::from)?;

        // 6) Remove orphaned skills from disk + DB targets
        if let Some(ref path) = project_path {
            let project = std::path::PathBuf::from(path);
            for (skill_id, skill_name) in &orphaned {
                for (agent_id, skill_path) in &agent_info {
                    let Some(skills_dir) =
                        project_agent_skills_dir(&project, agent_id, skill_path.as_deref())
                    else {
                        continue;
                    };
                    let target = skills_dir.join(skill_name);
                    if target.exists() || target.is_symlink() {
                        let _ = crate::library::skill::sync_engine::remove_target(&target);
                    }
                    let tool_key = project_tool_key(path, agent_id);
                    let _ = store.delete_target(skill_id, &tool_key);
                }
            }
        }

        Ok(())
    })
    .await
}

/// Bind a tag group to a project.
pub(in crate::library::skill) async fn add_project_tag_group_cmd(
    project_id: String,
    tag_group_id: String,
    store: Arc<LibraryStore>,
) -> Result<(), AppError> {
    run_blocking_result(move || {
        store
            .add_project_tag_group(&project_id, &tag_group_id)
            .map_err(AppError::from)
    })
    .await
}

/// Remove a tag group binding from a project.
pub(in crate::library::skill) async fn remove_project_tag_group_cmd(
    project_id: String,
    tag_group_id: String,
    store: Arc<LibraryStore>,
) -> Result<(), AppError> {
    run_blocking_result(move || {
        store
            .remove_project_tag_group(&project_id, &tag_group_id)
            .map_err(AppError::from)
    })
    .await
}

/// Get bound tag-group counts for all projects that have at least one binding.
pub(in crate::library::skill) async fn get_all_project_tag_group_counts(
    store: Arc<LibraryStore>,
) -> Result<Vec<ProjectTagGroupCountDto>, AppError> {
    run_blocking_result(move || {
        let rows = store
            .get_all_project_tag_group_counts()
            .map_err(AppError::from)?;
        Ok(rows
            .into_iter()
            .map(|(project_id, group_count)| ProjectTagGroupCountDto {
                project_id,
                group_count,
            })
            .collect())
    })
    .await
}

/// Get total project-local skill counts for all loaded projects.
pub(in crate::library::skill) async fn get_all_project_skill_counts(
    state: &AppStateWrapper,
) -> Result<Vec<ProjectSkillCountDto>, AppError> {
    let projects: Vec<(String, String)> = state
        .project_manager
        .lock()
        .map_err(AppError::from)?
        .list_projects()
        .into_iter()
        .map(|p| (p.id, p.path.to_string_lossy().to_string()))
        .collect();

    let agent_info: Vec<(String, Option<String>)> = state
        .agent_manager
        .lock()
        .map_err(AppError::from)?
        .get_agents()
        .iter()
        .filter(|a| a.enabled)
        .map(|a| (a.id.clone(), a.skill_path.clone()))
        .collect();

    let store = state.library_store.clone();
    run_blocking_result(move || {
        projects
            .into_iter()
            .map(|(project_id, project_path)| {
                let total_count = i64::try_from(
                    collect_project_disk_skills(&project_path, &agent_info, &store)?.len(),
                )
                .unwrap_or(0);
                Ok(ProjectSkillCountDto {
                    project_id,
                    total_count,
                })
            })
            .collect()
    })
    .await
}
