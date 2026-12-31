//! Project-local skill orchestration service implementation.

use std::path::PathBuf;

use crate::common::runtime::run_blocking_result;
use crate::library::skill::dto::ProjectDiskSkillDto;
use crate::library::skill::paths::{project_agent_skills_dir, project_tool_key};
use crate::library::skill::types::SkillTargetRecord;
use crate::{AppError, AppStateWrapper};

use super::{
    collect_project_disk_skills, deploy_project_skills, deploy_skill_to_project_agent,
    resolve_project_skill_target,
};

/// Scan agent-relative skill directories under a project root.
pub(in crate::library::skill) async fn get_project_skills(
    state: &AppStateWrapper,
    project_path: String,
) -> Result<Vec<ProjectDiskSkillDto>, AppError> {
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

    run_blocking_result(move || collect_project_disk_skills(&project_path, &agent_info, &store))
        .await
}

pub(in crate::library::skill) async fn apply_project_skills(
    state: &AppStateWrapper,
    project_id: String,
) -> Result<(), AppError> {
    let store = state.library_store.clone();

    // Resolve project path + selected_agents under project manager lock
    let (project_path, selected_agents): (Option<String>, Vec<String>) = {
        let pm = state.project_manager.lock().map_err(AppError::from)?;
        match pm.get_project(&project_id) {
            Some(p) => (
                Some(p.path.to_string_lossy().to_string()),
                p.selected_agents.clone(),
            ),
            None => (None, vec![]),
        }
    };

    let Some(project_path) = project_path else {
        return Err(AppError::NotFound(format!(
            "Project not found: {project_id}"
        )));
    };

    let project = PathBuf::from(&project_path);
    let selected_agents = {
        let am = state.agent_manager.lock().map_err(AppError::from)?;
        selected_agents
            .iter()
            .filter(|agent_id| {
                am.get_agent(agent_id)
                    .and_then(|agent| agent.skill_path.as_deref())
                    .is_some()
            })
            .cloned()
            .collect::<Vec<_>>()
    };

    for agent_id in &selected_agents {
        let agent_skill_path = {
            let am = state.agent_manager.lock().map_err(AppError::from)?;
            am.get_agent(agent_id)
                .and_then(|agent| agent.skill_path.clone())
        };
        let Some((resolved_agent_id, skills_dir)) =
            resolve_project_skill_target(&project, Some(agent_id), agent_skill_path.as_deref())
        else {
            log::debug!(
                "apply_project_skills: agent {agent_id} for project {project_id} has no project-capable target; skip"
            );
            continue;
        };

        let store = store.clone();
        let project_path = project_path.clone();
        let project = project.clone();
        let project_id = project_id.clone();

        run_blocking_result(move || {
            let tg_ids = store
                .get_project_tag_groups(&project_id)
                .map_err(AppError::from)?;
            if tg_ids.is_empty() {
                return Ok(());
            }

            if !project.is_dir() {
                return Err(AppError::NotFound(format!(
                    "Project path not found: {project_path}"
                )));
            }

            // Deduplicate skills across multiple tag groups
            let mut seen = std::collections::HashSet::new();
            let mut skills = Vec::new();
            for tg_id in &tg_ids {
                for skill in store
                    .get_skills_for_tag_group(tg_id)
                    .map_err(AppError::from)?
                {
                    if seen.insert(skill.id.clone()) {
                        skills.push(skill);
                    }
                }
            }
            let tool_key = project_tool_key(&project_path, &resolved_agent_id);
            for (skill_id, target) in deploy_project_skills(&skills_dir, &skills) {
                let target_rec = SkillTargetRecord {
                    id: uuid::Uuid::new_v4().to_string(),
                    skill_id: skill_id.clone(),
                    tool: tool_key.clone(),
                    target_path: target.to_string_lossy().to_string(),
                    mode: "symlink".to_string(),
                    status: "ok".to_string(),
                    synced_at: Some(chrono::Utc::now().timestamp_millis()),
                    last_error: None,
                };
                let _ = store.delete_target(&skill_id, &tool_key);
                let _ = store.insert_target(&target_rec);
            }
            Ok(())
        })
        .await?;
    }

    Ok(())
}

pub(in crate::library::skill) async fn import_skills_to_project(
    state: &AppStateWrapper,
    project_path: String,
    skill_ids: Vec<String>,
    agent_ids: Vec<String>,
) -> Result<u32, AppError> {
    let store = state.library_store.clone();
    // Validate agents exist and collect skill_path for project dir resolution
    let agent_paths: std::collections::HashMap<String, Option<String>> = {
        let am = state.agent_manager.lock().map_err(AppError::from)?;
        let mut map = std::collections::HashMap::new();
        for id in &agent_ids {
            let agent = am
                .get_agent(id)
                .ok_or_else(|| AppError::NotFound(format!("Agent not found: {}", id)))?;
            map.insert(id.clone(), agent.skill_path.clone());
        }
        map
    };

    run_blocking_result(move || {
        let project = PathBuf::from(&project_path);
        if !project.is_dir() {
            return Err(AppError::NotFound(format!(
                "Project path not found: {}",
                project_path
            )));
        }

        let mut installed = 0u32;
        for skill_id in &skill_ids {
            let skill = store
                .get_skill_by_id(skill_id)
                .map_err(AppError::from)?
                .ok_or_else(|| AppError::NotFound(format!("Skill '{}' not found", skill_id)))?;

            let source = PathBuf::from(&skill.central_path);
            if !source.exists() {
                return Err(AppError::NotFound(format!(
                    "Skill directory not found: {}",
                    skill.central_path
                )));
            }

            for agent_id in &agent_ids {
                let sp = agent_paths.get(agent_id).and_then(|p| p.as_deref());
                let Some(skills_dir) = project_agent_skills_dir(&project, agent_id, sp) else {
                    // Skip agents without a known project-relative skills layout
                    continue;
                };
                let target = skills_dir.join(&skill.name);
                if let Some(parent) = target.parent() {
                    std::fs::create_dir_all(parent).map_err(AppError::from)?;
                }
                if target.exists() || target.is_symlink() {
                    let _ = std::fs::remove_file(&target);
                    if target.is_dir() {
                        let _ = std::fs::remove_dir_all(&target);
                    }
                }

                #[cfg(unix)]
                std::os::unix::fs::symlink(&source, &target).map_err(AppError::from)?;
                #[cfg(not(unix))]
                {
                    crate::library::skill::sync_engine::copy_dir_recursive(&source, &target)
                        .map_err(AppError::from)?;
                }

                let tool_key = project_tool_key(&project_path, agent_id);
                let target_rec = SkillTargetRecord {
                    id: uuid::Uuid::new_v4().to_string(),
                    skill_id: skill.id.clone(),
                    tool: tool_key,
                    target_path: target.to_string_lossy().to_string(),
                    mode: "symlink".to_string(),
                    status: "ok".to_string(),
                    synced_at: Some(chrono::Utc::now().timestamp_millis()),
                    last_error: None,
                };
                let _ = store.insert_target(&target_rec);
                installed += 1;
            }
        }
        Ok(installed)
    })
    .await
}

pub(in crate::library::skill) async fn set_project_skill_agent_enabled(
    state: &AppStateWrapper,
    project_path: String,
    skill_name: String,
    skill_id: Option<String>,
    agent_id: String,
    enabled: bool,
) -> Result<(), AppError> {
    let store = state.library_store.clone();
    let agent_skill_path = state
        .agent_manager
        .lock()
        .map_err(AppError::from)?
        .get_agent(&agent_id)
        .map(|a| a.skill_path.clone())
        .ok_or_else(|| AppError::NotFound(format!("Agent not found: {}", agent_id)))?;

    run_blocking_result(move || {
        let project = PathBuf::from(&project_path);
        let skills_dir = project_agent_skills_dir(&project, &agent_id, agent_skill_path.as_deref())
            .ok_or_else(|| {
                AppError::InvalidInput(format!("No project skill path for agent '{}'", agent_id))
            })?;
        let target = skills_dir.join(&skill_name);
        let tool_key = project_tool_key(&project_path, &agent_id);

        if enabled {
            let sid = skill_id.ok_or_else(|| {
                AppError::InvalidInput(
                    "Cannot re-enable a non-library skill without skill_id".into(),
                )
            })?;
            let skill = store
                .get_skill_by_id(&sid)
                .map_err(AppError::from)?
                .ok_or_else(|| AppError::NotFound(format!("Skill '{}' not found", sid)))?;
            let source = PathBuf::from(&skill.central_path);
            if !source.exists() {
                return Err(AppError::NotFound(format!(
                    "Skill directory not found: {}",
                    skill.central_path
                )));
            }
            deploy_skill_to_project_agent(&source, &target)?;
            let target_rec = SkillTargetRecord {
                id: uuid::Uuid::new_v4().to_string(),
                skill_id: sid,
                tool: tool_key,
                target_path: target.to_string_lossy().to_string(),
                mode: "symlink".to_string(),
                status: "ok".to_string(),
                synced_at: Some(chrono::Utc::now().timestamp_millis()),
                last_error: None,
            };
            store.insert_target(&target_rec).map_err(AppError::from)?;
        } else {
            if target.exists() || target.is_symlink() {
                let _ = crate::library::skill::sync_engine::remove_target(&target);
            }
            if let Some(sid) = skill_id.as_ref() {
                let target_rec = SkillTargetRecord {
                    id: uuid::Uuid::new_v4().to_string(),
                    skill_id: sid.clone(),
                    tool: tool_key,
                    target_path: target.to_string_lossy().to_string(),
                    mode: "symlink".to_string(),
                    status: "disabled".to_string(),
                    synced_at: Some(chrono::Utc::now().timestamp_millis()),
                    last_error: None,
                };
                let _ = store.insert_target(&target_rec);
            }
        }
        Ok(())
    })
    .await
}

pub(in crate::library::skill) async fn set_project_skill_enabled(
    state: &AppStateWrapper,
    project_path: String,
    skill_name: String,
    skill_id: Option<String>,
    agent_ids: Vec<String>,
    enabled: bool,
) -> Result<(), AppError> {
    for agent_id in agent_ids {
        set_project_skill_agent_enabled(
            state,
            project_path.clone(),
            skill_name.clone(),
            skill_id.clone(),
            agent_id,
            enabled,
        )
        .await?;
    }
    Ok(())
}

pub(in crate::library::skill) async fn remove_skill_from_project(
    state: &AppStateWrapper,
    project_path: String,
    skill_name: String,
    agent_ids: Option<Vec<String>>,
    skill_id: Option<String>,
) -> Result<(), AppError> {
    let store = state.library_store.clone();
    let agent_paths: std::collections::HashMap<String, Option<String>> = state
        .agent_manager
        .lock()
        .map_err(AppError::from)?
        .get_agents()
        .iter()
        .map(|a| (a.id.clone(), a.skill_path.clone()))
        .collect();

    run_blocking_result(move || {
        let project = PathBuf::from(&project_path);
        let targets: Vec<String> =
            agent_ids.unwrap_or_else(|| agent_paths.keys().cloned().collect());
        for agent_id in targets {
            let sp = agent_paths.get(&agent_id).and_then(|p| p.as_deref());
            let Some(skills_dir) = project_agent_skills_dir(&project, &agent_id, sp) else {
                continue;
            };
            let path = skills_dir.join(&skill_name);
            if path.exists() || path.is_symlink() {
                let _ = crate::library::skill::sync_engine::remove_target(&path);
            }
            if let Some(ref sid) = skill_id {
                let tool_key = project_tool_key(&project_path, &agent_id);
                let _ = store.delete_target(sid, &tool_key);
            }
        }
        Ok(())
    })
    .await
}
