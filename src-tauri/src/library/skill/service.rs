//! 技能域的**业务编排**：扫描、安装、同步、部署、项目级启用/停用。
//!
//! 命令层（`commands/`）只做参数接收、校验与调度，真正的编排在这里 —— 这是红线 6
//! 「Command 层保持极薄」的落地。

use std::path::PathBuf;

#[allow(clippy::wildcard_imports)]
use super::types::*;
#[allow(clippy::wildcard_imports)]
use super::{dto::*, paths::*};
use crate::agent::builtin::builtin_configs;
use crate::agent::path_resolver::PathResolver;
use crate::common::agent::types::AgentConfig;
use crate::library::LibraryStore;
use crate::AppError;

#[path = "commands/agent_service.rs"]
mod agent_service;
#[path = "commands/install_service.rs"]
mod install_service;
#[path = "commands/marketplace_service.rs"]
mod marketplace_service;
#[path = "commands/project_binding_service.rs"]
mod project_binding_service;
#[path = "commands/project_service.rs"]
mod project_service;
#[path = "commands/prompt_service.rs"]
mod prompt_service;
#[path = "commands/skill_service.rs"]
mod skill_service;
#[path = "commands/sync_service.rs"]
mod sync_service;
#[path = "commands/tag_service.rs"]
mod tag_service;

pub(super) use agent_service::*;
pub(super) use install_service::*;
pub(super) use marketplace_service::*;
pub(super) use project_binding_service::*;
pub(super) use project_service::*;
pub(super) use prompt_service::*;
pub(super) use skill_service::*;
pub(super) use sync_service::*;
pub(super) use tag_service::*;

/// Re-parse SKILL.md when DB description is empty; persist if found.
pub(super) fn enrich_skill_description(store: &LibraryStore, mut s: SkillRecord) -> SkillRecord {
    let needs_desc = s
        .description
        .as_ref()
        .map(|d| d.trim().is_empty())
        .unwrap_or(true);
    if !needs_desc {
        return s;
    }
    let path = PathBuf::from(&s.central_path);
    if !path.is_dir() {
        return s;
    }
    let meta = super::skill_metadata::parse_skill_md(&path);
    if let Some(desc) = meta.description {
        if !desc.trim().is_empty() {
            s.description = Some(desc);
            let _ = store.update_skill(&s);
        }
    }
    s
}

/// 目录中**实际存在**的首个文档文件；无则 None。
pub(super) fn existing_skill_doc_path(dir: &std::path::Path) -> Option<std::path::PathBuf> {
    DOC_CANDIDATES
        .iter()
        .map(|name| dir.join(name))
        .find(|path| path.exists())
}

pub(super) fn read_skill_doc_from_dir(
    dir: &std::path::Path,
) -> Result<SkillDocumentDtoOut, AppError> {
    let path = existing_skill_doc_path(dir)
        .ok_or_else(|| AppError::NotFound("No documentation file found".to_string()))?;
    let content = std::fs::read_to_string(&path).map_err(AppError::from)?;
    Ok(SkillDocumentDtoOut { content })
}

/// Build the list of agents to scan, applying custom path overrides from config.
pub(super) fn build_scan_agents(state: &crate::AppStateWrapper) -> Vec<AgentConfig> {
    let mut agents = builtin_configs();

    // Apply custom path overrides from config (legacy `customToolPathOverrides` →
    // 覆盖全局 skill_path，即扫描目标)。
    if let Ok(config) = state.storage_manager.load_config() {
        if let Some(overrides) = config
            .get("customToolPathOverrides")
            .and_then(|v| v.as_object())
        {
            for agent in &mut agents {
                if let Some(path) = overrides.get(&agent.id).and_then(|v| v.as_str()) {
                    agent.skill_path = Some(path.to_string());
                }
            }
        }
    }

    agents
}

/// Collect skill deploy targets from AgentManager (preferred) with plugin fallback.
pub(super) fn resolve_sync_targets(state: &crate::AppStateWrapper) -> Vec<SkillTargetDir> {
    let agent_triples: Vec<(String, bool, Option<String>)> = state
        .agent_manager
        .lock()
        .map(|am| {
            am.get_agents()
                .iter()
                .map(|a| (a.id.clone(), a.enabled, a.skill_path.clone()))
                .collect()
        })
        .unwrap_or_default();

    let mut targets = skill_targets_from_agents(&agent_triples);
    if targets.is_empty() {
        // Fallback when agents not yet loaded: Neeko built-in agent plugins only
        const FALLBACK_KEYS: &[&str] = &[
            "opencode",
            "claude-code",
            "gemini",
            "codex",
            "qoder",
            "codebuddy",
            "pi",
            "omp",
            "reasonix",
        ];
        let resolver = PathResolver::new(None);
        targets = builtin_configs()
            .into_iter()
            .filter(|c| FALLBACK_KEYS.contains(&c.id.as_str()))
            .filter_map(|c| {
                // 全局 skills 目录（skill_path）作为扫描/同步目标。
                let dir = resolver.resolve_str(c.skill_path.as_deref()?);
                Some(SkillTargetDir { key: c.id, dir })
            })
            .collect();
    }
    targets
}

/// Deploy a list of skills to all resolved agent skill directories (install-only, no remove).
pub(super) fn sync_skills_to_targets(
    store: &LibraryStore,
    skills: &[SkillRecord],
    targets: &[SkillTargetDir],
    configured_mode: Option<&str>,
) {
    for skill in skills {
        if !skill.enabled {
            continue;
        }
        let source = PathBuf::from(&skill.central_path);
        if !source.exists() {
            log::warn!(
                "Skill central path missing, skip sync: {} ({})",
                skill.name,
                skill.central_path
            );
            continue;
        }
        for target in targets {
            let dest = target.dir.join(&skill.name);
            let mode = super::sync_engine::sync_mode_for_tool(configured_mode);
            match super::sync_engine::sync_skill(&source, &dest, mode) {
                Ok(actual_mode) => {
                    let now = chrono::Utc::now().timestamp_millis();
                    let rec = SkillTargetRecord {
                        id: uuid::Uuid::new_v4().to_string(),
                        skill_id: skill.id.clone(),
                        tool: target.key.clone(),
                        target_path: dest.to_string_lossy().to_string(),
                        mode: actual_mode.as_str().to_string(),
                        status: "ok".to_string(),
                        synced_at: Some(now),
                        last_error: None,
                    };
                    let _ = store.delete_target(&skill.id, &target.key);
                    let _ = store.insert_target(&rec);
                }
                Err(e) => {
                    log::warn!(
                        "Failed to sync skill {} to {}: {e}",
                        skill.id,
                        dest.display()
                    );
                }
            }
        }
    }
}

pub(super) fn deploy_skill_to_project_agent(
    source: &std::path::Path,
    target: &std::path::Path,
) -> Result<(), AppError> {
    if let Some(parent) = target.parent() {
        std::fs::create_dir_all(parent).map_err(AppError::from)?;
    }
    if target.exists() || target.is_symlink() {
        let _ = super::sync_engine::remove_target(target);
    }
    #[cfg(unix)]
    std::os::unix::fs::symlink(source, target).map_err(AppError::from)?;
    #[cfg(not(unix))]
    {
        super::sync_engine::copy_dir_recursive(source, target).map_err(AppError::from)?;
    }
    Ok(())
}

pub(super) fn deploy_project_skills(
    skills_dir: &std::path::Path,
    skills: &[SkillRecord],
) -> Vec<(String, PathBuf)> {
    let mut deployed = Vec::new();
    for skill in skills {
        if !skill.enabled {
            continue;
        }
        let source = PathBuf::from(&skill.central_path);
        if !source.exists() {
            log::warn!(
                "Skill central path missing, skip apply: {} ({})",
                skill.name,
                skill.central_path
            );
            continue;
        }
        let target = skills_dir.join(&skill.name);
        if let Err(e) = deploy_skill_to_project_agent(&source, &target) {
            log::warn!(
                "Failed to apply skill {} to {}: {e}",
                skill.id,
                target.display()
            );
            continue;
        }
        deployed.push((skill.id.clone(), target));
    }
    deployed
}

pub(super) fn resolve_project_skill_target(
    project_path: &std::path::Path,
    selected_agent: Option<&str>,
    agent_skill_path: Option<&str>,
) -> Option<(String, PathBuf)> {
    let agent_id = selected_agent.map(str::trim).filter(|id| !id.is_empty())?;
    let skill_path = agent_skill_path
        .map(str::trim)
        .filter(|path| !path.is_empty())?;
    let skills_dir = project_agent_skills_dir(project_path, agent_id, Some(skill_path))?;
    skills_dir
        .starts_with(project_path)
        .then(|| (agent_id.to_string(), skills_dir))
}

pub(super) fn scan_skill_dir(
    dir: &std::path::Path,
    central: &std::path::Path,
    central_map: &std::collections::HashMap<String, String>,
) -> Vec<AgentDiskSkillDto> {
    let mut skills = Vec::new();
    if !dir.exists() || !dir.is_dir() {
        return skills;
    }
    let Ok(entries) = std::fs::read_dir(dir) else {
        return skills;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        // is_dir() follows symlinks; accept skill dirs and skill-dir symlinks
        if !path.is_dir() {
            continue;
        }
        if !super::skill_metadata::is_valid_skill_dir(&path) {
            continue;
        }

        let name_guess = super::skill_metadata::infer_skill_name(&path);
        let description = super::skill_metadata::parse_skill_md(&path).description;
        let path_abs = path.to_string_lossy().to_string();
        let (managed, skill_id) = if let Ok(target) = std::fs::read_link(&path) {
            if target.starts_with(central) {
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
    skills.sort_by(|a, b| b.managed.cmp(&a.managed).then(a.name.cmp(&b.name)));
    skills
}

pub(super) fn collect_project_disk_skills(
    project_path: &str,
    agent_info: &[(String, Option<String>)],
    store: &LibraryStore,
) -> Result<Vec<ProjectDiskSkillDto>, AppError> {
    let managed_skills = store.get_all_skills().map_err(AppError::from)?;
    let central = super::central_repo::skills_dir();
    let central_map: std::collections::HashMap<String, String> = managed_skills
        .iter()
        .map(|s| (s.central_path.clone(), s.id.clone()))
        .collect();
    let skill_by_id: std::collections::HashMap<String, super::types::SkillRecord> = managed_skills
        .into_iter()
        .map(|s| (s.id.clone(), s))
        .collect();

    let project = PathBuf::from(project_path);
    #[allow(clippy::type_complexity)]
    let mut by_name: std::collections::BTreeMap<
        String,
        (
            Option<String>,
            Option<String>,
            bool,
            Option<String>,
            std::collections::BTreeMap<String, ProjectSkillAgentStateDto>,
        ),
    > = std::collections::BTreeMap::new();

    for (agent_id, skill_path) in agent_info {
        let Some(skills_dir) = project_agent_skills_dir(&project, agent_id, skill_path.as_deref())
        else {
            continue;
        };
        let found = scan_skill_dir(&skills_dir, &central, &central_map);
        for s in found {
            let entry = by_name.entry(s.name.clone()).or_insert_with(|| {
                (
                    s.description.clone(),
                    Some(s.path.clone()),
                    s.managed,
                    s.skill_id.clone(),
                    std::collections::BTreeMap::new(),
                )
            });
            if entry.0.is_none() && s.description.is_some() {
                entry.0 = s.description.clone();
            }
            if entry.3.is_none() && s.skill_id.is_some() {
                entry.3 = s.skill_id.clone();
                entry.2 = s.managed;
            }
            entry.4.insert(
                agent_id.clone(),
                ProjectSkillAgentStateDto {
                    agent_id: agent_id.clone(),
                    enabled: true,
                    path: s.path.clone(),
                },
            );
        }
    }

    let all_targets = store.get_all_targets().unwrap_or_default();
    for t in all_targets {
        let Some(agent_id) = agent_id_from_project_tool(&t.tool, project_path) else {
            continue;
        };
        if t.status != "disabled" {
            continue;
        }
        let skill_rec = skill_by_id.get(&t.skill_id);
        let name = skill_rec.map(|s| s.name.clone()).unwrap_or_else(|| {
            std::path::Path::new(&t.target_path)
                .file_name()
                .map(|n| n.to_string_lossy().to_string())
                .unwrap_or_else(|| t.skill_id.clone())
        });
        let entry = by_name.entry(name.clone()).or_insert_with(|| {
            (
                skill_rec.and_then(|s| s.description.clone()),
                Some(t.target_path.clone()),
                true,
                Some(t.skill_id.clone()),
                std::collections::BTreeMap::new(),
            )
        });
        if entry.3.is_none() {
            entry.3 = Some(t.skill_id.clone());
            entry.2 = true;
        }
        if entry.0.is_none() {
            entry.0 = skill_rec.and_then(|s| s.description.clone());
        }
        entry
            .4
            .entry(agent_id.clone())
            .or_insert_with(|| ProjectSkillAgentStateDto {
                agent_id: agent_id.clone(),
                enabled: false,
                path: t.target_path.clone(),
            });
    }

    let mut out: Vec<ProjectDiskSkillDto> = by_name
        .into_iter()
        .map(
            |(name, (description, path_opt, managed, skill_id, agents_map))| {
                let agents: Vec<ProjectSkillAgentStateDto> = agents_map.into_values().collect();
                let enabled = agents.iter().any(|a| a.enabled);
                let path = agents
                    .iter()
                    .find(|a| a.enabled)
                    .or_else(|| agents.first())
                    .map(|a| a.path.clone())
                    .or(path_opt)
                    .unwrap_or_default();
                let agent_ids: Vec<String> = agents.iter().map(|a| a.agent_id.clone()).collect();
                ProjectDiskSkillDto {
                    name,
                    description,
                    path,
                    managed,
                    skill_id,
                    enabled,
                    agents,
                    agent_ids,
                }
            },
        )
        .collect();
    out.sort_by(|a, b| a.name.cmp(&b.name));
    Ok(out)
}

pub(super) fn input_to_prompt_record(
    id: String,
    input: &CreatePromptInput,
    now: i64,
) -> super::types::PromptRecord {
    super::types::PromptRecord {
        id,
        name: input.name.clone(),
        description: input.description.clone(),
        content: input.content.clone(),
        slash: input.slash.clone(),
        tags: input.tags.clone(),
        scope: input.scope.clone().unwrap_or_else(|| "global".to_string()),
        project_id: input.project_id.clone(),
        kind: input.kind.clone().unwrap_or_else(|| "prompt".to_string()),
        favorite: false,
        usage_count: 0,
        last_used_at: None,
        created_at: now,
        updated_at: now,
        variables: input
            .variables
            .iter()
            .map(|v| super::types::PromptVariableRecord {
                name: v.name.clone(),
                description: v.description.clone(),
                default: v.default.clone(),
                required: v.required,
            })
            .collect(),
    }
}

/// 技能目录内的文档文件名候选（唯一清单：读与写共用，防止「读 skill.md、写
/// SKILL.md」的不对称 —— 那会新建文件遮蔽原文档）。
pub(super) const DOC_CANDIDATES: &[&str] = &[
    "SKILL.md",
    "skill.md",
    "CLAUDE.md",
    "README.md",
    "readme.md",
];
