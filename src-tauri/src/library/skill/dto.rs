//! 技能域对前端的 API 契约类型（DTO）。
//!
//! 这一层只拥有**数据形状**：不含命令实现，也不含业务编排。命令层（`commands/`）与编排层
//! （`service.rs`）都从这里取类型，因此「某个返回给前端的字段长什么样」只需读这一个文件。

use serde::{Deserialize, Serialize};

#[allow(clippy::wildcard_imports)]
use super::types::*;

/// Managed skill DTO returned to the frontend.
#[derive(Debug, Clone, Serialize)]
pub struct ManagedSkillDtoOut {
    /// Unique skill identifier.
    pub id: String,
    /// Display name.
    pub name: String,
    /// Optional description.
    pub description: Option<String>,
    /// Source type ("local", "git", "skillssh").
    pub source_type: String,
    /// Original source reference.
    pub source_ref: Option<String>,
    /// Resolved source reference (e.g. full git URL after shorthand expansion).
    pub source_ref_resolved: Option<String>,
    /// Optional subpath within the source repository.
    pub source_subpath: Option<String>,
    /// Git branch name.
    pub source_branch: Option<String>,
    /// Current local git revision.
    pub source_revision: Option<String>,
    /// Latest remote revision from last update check.
    pub remote_revision: Option<String>,
    /// Absolute path in the central repository.
    pub central_path: String,
    /// Whether the skill is enabled.
    pub enabled: bool,
    /// Current status.
    pub status: String,
    /// Update status.
    pub update_status: String,
    /// Associated tags.
    pub tags: Vec<String>,
    /// Timestamp of last update check.
    pub last_checked_at: Option<i64>,
    /// Creation timestamp.
    pub created_at: i64,
    /// Last update timestamp.
    pub updated_at: i64,
}

/// A skill found in an agent's skills directory on disk.
#[derive(Debug, Clone, Serialize)]
pub struct AgentDiskSkillDto {
    /// Skill name derived from directory name.
    pub name: String,
    /// Optional description from SKILL.md frontmatter.
    pub description: Option<String>,
    /// Absolute path on disk.
    pub path: String,
    /// Whether this skill is managed in the central library.
    pub managed: bool,
    /// If managed, the library skill ID.
    pub skill_id: Option<String>,
}

/// Agent skill group DTO — skills found in an agent's skills directory.
#[derive(Debug, Clone, Serialize)]
pub struct AgentSkillGroupDto {
    /// Agent ID (matches `AgentConfig.id` / `SkillTargetRecord.tool`).
    pub agent_id: String,
    /// Human-readable agent name.
    pub agent_name: String,
    /// Optional icon identifier.
    pub agent_icon: Option<String>,
    /// Whether the agent is enabled.
    pub agent_enabled: bool,
    /// Absolute path to the agent's skills directory on disk, if any.
    pub agent_skill_path: Option<String>,
    /// Skills found in the agent's skills directory.
    pub skills: Vec<AgentDiskSkillDto>,
}

/// Tag group DTO returned to the frontend.
#[derive(Debug, Serialize)]
pub struct TagGroupDtoOut {
    /// Unique identifier.
    pub id: String,
    /// Display name.
    pub name: String,
    /// Optional description.
    pub description: Option<String>,
    /// Optional icon identifier.
    pub icon: Option<String>,
    /// UI sort order.
    pub sort_order: i32,
    /// Number of skills in the group.
    pub skill_count: i64,
    /// Creation timestamp.
    pub created_at: i64,
    /// Last update timestamp.
    pub updated_at: i64,
}

/// Skill document content DTO returned to the frontend.
#[derive(Debug, Serialize)]
pub struct SkillDocumentDtoOut {
    /// Raw markdown content of the skill document.
    pub content: String,
}

/// A discovered unmanaged skill from tool directory scanning.
#[derive(Debug, serde::Serialize)]
pub struct DiscoveredSkillDto {
    /// Unique identifier for the discovered skill.
    pub id: String,
    /// Source tool key.
    pub tool: String,
    /// Absolute path where the skill was found.
    pub found_path: String,
    /// Inferred name from the directory.
    pub name_guess: Option<String>,
}

/// Git installation preview: cloned repo info and available skill directories.
#[derive(Debug, serde::Serialize)]
pub struct GitSkillPreviewDto {
    /// Preview identifier.
    pub id: String,
    /// Cloned git URL.
    pub clone_url: String,
    /// Branch used for cloning.
    pub branch: Option<String>,
    /// Skill directories found in the repository.
    pub available_skills: Vec<super::installer::GitSkillInfo>,
}

/// Input for confirming a git-based skill installation.
#[derive(Debug, serde::Deserialize)]
pub struct ConfirmGitInstallInput {
    /// Preview ID from preview_git_install.
    pub preview_id: String,
    /// Selected skill path within the cloned repo.
    pub selected_path: String,
    /// Optional custom name for the skill.
    pub name: Option<String>,
}

/// Result of a skill update check.
#[derive(Debug, serde::Serialize)]
pub struct CheckUpdateResult {
    /// Update status string.
    pub status: String,
    /// Remote revision if an update is available.
    pub remote_revision: Option<String>,
}

/// Total project-local skill count per project.
#[derive(Debug, Clone, Serialize)]
pub struct ProjectSkillCountDto {
    /// Project identifier.
    pub project_id: String,
    /// Total number of project-local skill entries shown in Project Skills.
    pub total_count: i64,
}

/// Bound tag-group count per project (declaration layer only).
#[derive(Debug, Clone, Serialize)]
pub struct ProjectTagGroupCountDto {
    /// Project identifier.
    pub project_id: String,
    /// Number of tag groups bound via `project_tag_groups`.
    pub group_count: i64,
}

/// Per-agent enable state for a project skill.
#[derive(Debug, Clone, Serialize)]
pub struct ProjectSkillAgentStateDto {
    /// Agent id.
    pub agent_id: String,
    /// Whether the skill is active (symlink present) for this agent.
    pub enabled: bool,
    /// Absolute path under the project for this agent.
    pub path: String,
}

/// A skill found under a project's agent-relative skills dir (e.g. `.claude/skills`).
#[derive(Debug, Clone, Serialize)]
pub struct ProjectDiskSkillDto {
    /// Skill directory name.
    pub name: String,
    /// Optional description.
    pub description: Option<String>,
    /// Representative absolute path (first enabled agent, else first agent).
    pub path: String,
    /// Whether linked to the central library.
    pub managed: bool,
    /// Library skill id when managed.
    pub skill_id: Option<String>,
    /// True if enabled for at least one agent.
    pub enabled: bool,
    /// All agent associations (enabled and paused).
    pub agents: Vec<ProjectSkillAgentStateDto>,
    /// Convenience: all agent ids (enabled + paused).
    pub agent_ids: Vec<String>,
}

/// Skills.sh marketplace skill DTO.
#[derive(Debug, Serialize, Deserialize)]
pub struct SkillsShSkillDto {
    /// Composite identifier (source/skill_id).
    pub id: String,
    /// Skill identifier on skills.sh.
    pub skill_id: String,
    /// Display name.
    pub name: String,
    /// GitHub source (owner/repo).
    pub source: String,
    /// Number of installations.
    pub installs: u64,
}

/// Prompt DTO returned to the frontend.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PromptDtoOut {
    /// Unique prompt identifier.
    pub id: String,
    /// Display name.
    pub name: String,
    /// Optional description.
    pub description: Option<String>,
    /// Prompt body.
    pub content: String,
    /// Slash command without the leading slash.
    pub slash: Option<String>,
    /// Tag names.
    pub tags: Vec<String>,
    /// Scope: "global" or "project".
    pub scope: String,
    /// Project id when scope = "project".
    pub project_id: Option<String>,
    /// Resource kind: "prompt" or "command".
    pub kind: String,
    /// Template variables.
    pub variables: Vec<PromptVariableDtoOut>,
    /// Whether favorited.
    pub favorite: bool,
    /// Usage counter.
    pub usage_count: i64,
    /// Timestamp of last use.
    pub last_used_at: Option<i64>,
    /// Creation timestamp.
    pub created_at: i64,
    /// Last update timestamp.
    pub updated_at: i64,
}

/// Variable DTO returned to the frontend.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PromptVariableDtoOut {
    /// Variable name without braces.
    pub name: String,
    /// Optional description.
    pub description: Option<String>,
    /// Default value.
    pub default: Option<String>,
    /// Whether required.
    pub required: bool,
}

/// Input for creating a prompt.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreatePromptInput {
    /// Display name.
    pub name: String,
    /// Optional description.
    pub description: Option<String>,
    /// Prompt body.
    pub content: String,
    /// Slash command without the leading slash.
    pub slash: Option<String>,
    /// Tag names.
    pub tags: Vec<String>,
    /// Scope: "global" or "project".
    pub scope: Option<String>,
    /// Project id when scope = "project".
    pub project_id: Option<String>,
    /// Resource kind: "prompt" (default) or "command".
    pub kind: Option<String>,
    /// Template variables.
    pub variables: Vec<PromptVariableDtoOut>,
}

/// Input for updating a prompt.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdatePromptInput {
    /// Display name.
    pub name: String,
    /// Optional description.
    pub description: Option<String>,
    /// Prompt body.
    pub content: String,
    /// Slash command without the leading slash.
    pub slash: Option<String>,
    /// Tag names.
    pub tags: Vec<String>,
    /// Scope: "global" or "project".
    pub scope: Option<String>,
    /// Project id when scope = "project".
    pub project_id: Option<String>,
    /// Resource kind: "prompt" (default) or "command".
    pub kind: Option<String>,
    /// Template variables.
    pub variables: Vec<PromptVariableDtoOut>,
    /// Whether favorited.
    pub favorite: Option<bool>,
}

pub(super) fn skill_to_dto(s: SkillRecord, tags: Vec<String>) -> ManagedSkillDtoOut {
    ManagedSkillDtoOut {
        tags,
        id: s.id,
        name: s.name,
        description: s.description,
        source_type: s.source_type,
        source_ref: s.source_ref,
        source_ref_resolved: s.source_ref_resolved,
        source_subpath: s.source_subpath,
        source_branch: s.source_branch,
        source_revision: s.source_revision,
        remote_revision: s.remote_revision,
        central_path: s.central_path,
        enabled: s.enabled,
        status: s.status,
        update_status: s.update_status,
        last_checked_at: s.last_checked_at,
        created_at: s.created_at,
        updated_at: s.updated_at,
    }
}

pub(super) fn prompt_to_dto(s: super::types::PromptRecord) -> PromptDtoOut {
    PromptDtoOut {
        id: s.id,
        name: s.name,
        description: s.description,
        content: s.content,
        slash: s.slash,
        tags: s.tags,
        scope: s.scope,
        project_id: s.project_id,
        kind: s.kind,
        favorite: s.favorite,
        usage_count: s.usage_count,
        last_used_at: s.last_used_at,
        created_at: s.created_at,
        updated_at: s.updated_at,
        variables: s
            .variables
            .into_iter()
            .map(|v| PromptVariableDtoOut {
                name: v.name,
                description: v.description,
                default: v.default,
                required: v.required,
            })
            .collect(),
    }
}
