//! Agent skill collection service implementation.

use crate::agent::path_resolver::PathResolver;
use crate::common::runtime::run_blocking_result;
use crate::library::skill::dto::{
    AgentDiskSkillDto, AgentSkillGroupDto, DiscoveredSkillDto, ManagedSkillDtoOut,
};
use crate::{AppError, AppStateWrapper};

use super::build_scan_agents;

pub(in crate::library::skill) async fn collect_agent_skills(
    state: &AppStateWrapper,
) -> Result<Vec<AgentSkillGroupDto>, AppError> {
    #[allow(clippy::type_complexity)]
    let agent_info: Vec<(String, String, Option<String>, bool, Option<String>)> = state
        .agent_manager
        .lock()
        .map_err(AppError::from)?
        .get_agents()
        .iter()
        .map(|a| {
            (
                a.id.clone(),
                a.name.clone(),
                a.icon.clone(),
                a.enabled,
                a.skill_path.clone(),
            )
        })
        .collect();

    let store = state.library_store.clone();
    let central = crate::library::skill::central_repo::skills_dir();

    run_blocking_result(move || {
        let managed_skills = store.get_all_skills().map_err(AppError::from)?;
        // Build a map: central_path -> skill_id for quick lookups
        let central_map: std::collections::HashMap<String, String> = managed_skills
            .iter()
            .map(|s| (s.central_path.clone(), s.id.clone()))
            .collect();

        let mut result: Vec<AgentSkillGroupDto> = Vec::new();

        for (id, name, icon, enabled, skill_path) in &agent_info {
            let Some(sp) = skill_path.as_ref() else {
                result.push(AgentSkillGroupDto {
                    agent_id: id.clone(),
                    agent_name: name.clone(),
                    agent_icon: icon.clone(),
                    agent_enabled: *enabled,
                    agent_skill_path: None,
                    skills: Vec::new(),
                });
                continue;
            };

            let resolver = PathResolver::new(None).with_agent_id(id);
            let skills_dir = resolver.resolve_str(sp);
            let path_str = skills_dir.to_string_lossy().to_string();

            let mut skills: Vec<AgentDiskSkillDto> = Vec::new();

            if skills_dir.exists() && skills_dir.is_dir() {
                if let Ok(entries) = std::fs::read_dir(&skills_dir) {
                    for entry in entries.flatten() {
                        let path = entry.path();
                        if !path.is_dir() {
                            continue;
                        }
                        if !crate::library::skill::skill_metadata::is_valid_skill_dir(&path) {
                            continue;
                        }

                        let name_guess =
                            crate::library::skill::skill_metadata::infer_skill_name(&path);
                        let description =
                            crate::library::skill::skill_metadata::parse_skill_md(&path)
                                .description;

                        let path_abs = path.to_string_lossy().to_string();

                        // Check if symlink to central repository
                        let (managed, skill_id) = if let Ok(target) = std::fs::read_link(&path) {
                            if target.starts_with(&central) {
                                let id = central_map.get(&target.to_string_lossy().to_string());
                                (true, id.cloned())
                            } else {
                                (false, None)
                            }
                        } else {
                            (false, None)
                        };

                        skills.push(AgentDiskSkillDto {
                            name: name_guess,
                            description,
                            path: path_abs,
                            managed,
                            skill_id,
                        });
                    }
                }
            }

            // Sort: managed skills first, then by name
            skills.sort_by(|a, b| b.managed.cmp(&a.managed).then(a.name.cmp(&b.name)));

            result.push(AgentSkillGroupDto {
                agent_id: id.clone(),
                agent_name: name.clone(),
                agent_icon: icon.clone(),
                agent_enabled: *enabled,
                agent_skill_path: Some(path_str),
                skills,
            });
        }

        // Sort: enabled agents first, then by name
        result.sort_by(|a, b| {
            b.agent_enabled
                .cmp(&a.agent_enabled)
                .then(a.agent_name.cmp(&b.agent_name))
        });

        Ok(result)
    })
    .await
}

/// Scan all tool directories for unmanaged skills.
pub(in crate::library::skill) async fn scan_local_skills(
    store: std::sync::Arc<crate::library::LibraryStore>,
    state: &AppStateWrapper,
) -> Result<Vec<DiscoveredSkillDto>, AppError> {
    let agents = build_scan_agents(state);
    run_blocking_result(move || {
        let skills = store.get_all_skills().map_err(AppError::from)?;
        let managed_paths: Vec<String> = skills.iter().map(|s| s.central_path.clone()).collect();
        let discovered = crate::library::skill::scanner::scan_local_skills(&managed_paths, &agents)
            .map_err(AppError::from)?;
        Ok(discovered
            .into_iter()
            .map(|d| DiscoveredSkillDto {
                id: d.id,
                tool: d.tool,
                found_path: d.found_path,
                name_guess: d.name_guess,
            })
            .collect())
    })
    .await
}

/// Import a discovered skill into the central repository.
pub(in crate::library::skill) async fn import_discovered_skill(
    discovered_path: String,
    name: Option<String>,
    store: std::sync::Arc<crate::library::LibraryStore>,
) -> Result<ManagedSkillDtoOut, AppError> {
    run_blocking_result(move || {
        let src = std::path::PathBuf::from(&discovered_path);
        let result = crate::library::skill::installer::install_from_local(&src, name.as_deref())
            .map_err(AppError::from)?;
        let now = chrono::Utc::now().timestamp_millis();
        let id = uuid::Uuid::new_v4().to_string();
        let skill = crate::library::skill::types::SkillRecord {
            id: id.clone(),
            name: result.name.clone(),
            description: result.description.clone(),
            source_type: "local".to_string(),
            source_ref: Some(discovered_path.clone()),
            source_ref_resolved: None,
            source_subpath: None,
            source_branch: None,
            source_revision: None,
            remote_revision: None,
            central_path: result.central_path.to_string_lossy().to_string(),
            content_hash: Some(result.content_hash),
            enabled: true,
            status: "ok".to_string(),
            update_status: "unknown".to_string(),
            last_checked_at: None,
            last_check_error: None,
            created_at: now,
            updated_at: now,
        };
        store.insert_skill(&skill).map_err(AppError::from)?;
        Ok(ManagedSkillDtoOut {
            id,
            name: skill.name.clone(),
            description: skill.description.clone(),
            source_type: "local".to_string(),
            source_ref: Some(discovered_path),
            source_ref_resolved: None,
            source_subpath: None,
            source_branch: None,
            source_revision: None,
            remote_revision: None,
            central_path: skill.central_path,
            enabled: true,
            status: "ok".to_string(),
            update_status: "unknown".to_string(),
            last_checked_at: None,
            tags: vec![],
            created_at: now,
            updated_at: now,
        })
    })
    .await
}

/// Deploy a managed skill from the central library to an agent's skills directory.
pub(in crate::library::skill) async fn import_skill_to_agent_cmd(
    skill_id: String,
    agent_id: String,
    state: &AppStateWrapper,
) -> Result<(), AppError> {
    let store = state.library_store.clone();

    let agent_skill_path = state
        .agent_manager
        .lock()
        .map_err(AppError::from)?
        .get_agent(&agent_id)
        .and_then(|a| a.skill_path.clone())
        .ok_or_else(|| AppError::NotFound(format!("Agent '{}' has no skill path", agent_id)))?;

    run_blocking_result(move || {
        let skill = store
            .get_skill_by_id(&skill_id)
            .map_err(AppError::from)?
            .ok_or_else(|| AppError::NotFound(format!("Skill '{}' not found", skill_id)))?;

        if !skill.enabled {
            return Err(AppError::InvalidInput(format!(
                "Skill '{}' is disabled in the library; enable it before installing to an agent",
                skill.name
            )));
        }

        let source = std::path::PathBuf::from(&skill.central_path);
        if !source.exists() {
            return Err(AppError::NotFound(format!(
                "Skill directory not found: {}",
                skill.central_path
            )));
        }

        let resolver = PathResolver::new(None).with_agent_id(&agent_id);
        let agent_skills_dir = resolver.resolve_str(&agent_skill_path);
        let target = agent_skills_dir.join(&skill.name);

        // Create parent directory if needed
        if let Some(parent) = target.parent() {
            std::fs::create_dir_all(parent).map_err(AppError::from)?;
        }

        // Remove existing if stale symlink
        if target.exists() || target.is_symlink() {
            let _ = std::fs::remove_file(&target);
        }

        // Create symlink
        #[cfg(unix)]
        std::os::unix::fs::symlink(&source, &target).map_err(AppError::from)?;
        #[cfg(not(unix))]
        {
            // Fallback: copy directory recursively
            crate::library::skill::sync_engine::copy_dir_recursive(&source, &target)
                .map_err(AppError::from)?;
        }

        // Record in skill_targets
        let target_rec = crate::library::skill::types::SkillTargetRecord {
            id: uuid::Uuid::new_v4().to_string(),
            skill_id: skill.id,
            tool: agent_id.clone(),
            target_path: target.to_string_lossy().to_string(),
            mode: "symlink".to_string(),
            status: "ok".to_string(),
            synced_at: Some(chrono::Utc::now().timestamp_millis()),
            last_error: None,
        };
        store.insert_target(&target_rec).map_err(AppError::from)?;

        Ok(())
    })
    .await
}

/// Remove a skill from an agent's skills directory (unlink symlink/copy + drop target record).
pub(in crate::library::skill) async fn remove_skill_from_agent_cmd(
    agent_id: String,
    skill_path: String,
    skill_id: Option<String>,
    state: &AppStateWrapper,
) -> Result<(), AppError> {
    let store = state.library_store.clone();

    // Ensure the agent exists and path belongs to its skill directory when configured.
    let agent_skill_path = state
        .agent_manager
        .lock()
        .map_err(AppError::from)?
        .get_agent(&agent_id)
        .and_then(|a| a.skill_path.clone());

    run_blocking_result(move || {
        let path = std::path::PathBuf::from(&skill_path);
        if !path.exists() && !path.is_symlink() {
            return Err(AppError::NotFound(format!(
                "Skill path not found: {}",
                skill_path
            )));
        }

        // Optional safety: path should sit under the agent's skill dir when known.
        if let Some(sp) = agent_skill_path.as_ref() {
            let resolver = PathResolver::new(None).with_agent_id(&agent_id);
            let agent_dir = resolver.resolve_str(sp);
            if let (Ok(agent_canon), Ok(Some(parent))) = (
                agent_dir.canonicalize(),
                path.parent().map(|p| p.canonicalize()).transpose(),
            ) {
                if !parent.starts_with(&agent_canon) {
                    return Err(AppError::InvalidInput(format!(
                        "Skill path is outside agent skill directory: {}",
                        skill_path
                    )));
                }
            }
        }

        crate::library::skill::sync_engine::remove_target(&path).map_err(AppError::from)?;

        if let Some(sid) = skill_id.as_deref() {
            let _ = store.delete_target(sid, &agent_id);
        } else {
            // Fall back: clear any target row matching this path + tool.
            let all = store.get_all_targets().unwrap_or_default();
            for t in all {
                if t.tool == agent_id && t.target_path == skill_path {
                    let _ = store.delete_target(&t.skill_id, &agent_id);
                }
            }
        }

        Ok(())
    })
    .await
}
