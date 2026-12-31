//! 项目内 Agent 技能目录：扫描、导入、启停与移除。
//!
//! 只做命令层（红线 6）：参数接收 → 校验 → 取 `State` → 调度 `service` → `map_err`。

use tauri::State;

use crate::library::skill::dto::ProjectDiskSkillDto;
use crate::library::skill::service::{
    get_project_skills as get_project_skills_service, import_skills_to_project,
    remove_skill_from_project, set_project_skill_agent_enabled, set_project_skill_enabled,
};
use crate::AppError;

/// Scan agent-relative skill directories under a project root.
#[tauri::command]
pub async fn get_project_skills_cmd(
    project_path: String,
    state: State<'_, crate::AppStateWrapper>,
) -> Result<Vec<ProjectDiskSkillDto>, AppError> {
    get_project_skills_service(state.inner(), project_path).await
}

/// Import library skills into project-local agent skill directories for selected agents.
///
/// Target path: `{project_path}/{adapter.relative_skills_dir}/{skill_name}`
/// (e.g. `go-demo/.claude/skills/code-review`).
#[tauri::command]
pub async fn import_skills_to_project_cmd(
    project_path: String,
    skill_ids: Vec<String>,
    agent_ids: Vec<String>,
    state: State<'_, crate::AppStateWrapper>,
) -> Result<u32, AppError> {
    if skill_ids.is_empty() {
        return Err(AppError::InvalidInput("No skills selected".into()));
    }
    if agent_ids.is_empty() {
        return Err(AppError::InvalidInput("No agents selected".into()));
    }

    import_skills_to_project(state.inner(), project_path, skill_ids, agent_ids).await
}

/// Enable or pause a project skill for a single agent (symlink on/off + target status).
#[tauri::command]
pub async fn set_project_skill_agent_enabled_cmd(
    project_path: String,
    skill_name: String,
    skill_id: Option<String>,
    agent_id: String,
    enabled: bool,
    state: State<'_, crate::AppStateWrapper>,
) -> Result<(), AppError> {
    set_project_skill_agent_enabled(
        state.inner(),
        project_path,
        skill_name,
        skill_id,
        agent_id,
        enabled,
    )
    .await
}

/// Enable or pause a project skill for all listed agents.
#[tauri::command]
pub async fn set_project_skill_enabled_cmd(
    project_path: String,
    skill_name: String,
    skill_id: Option<String>,
    agent_ids: Vec<String>,
    enabled: bool,
    state: State<'_, crate::AppStateWrapper>,
) -> Result<(), AppError> {
    set_project_skill_enabled(
        state.inner(),
        project_path,
        skill_name,
        skill_id,
        agent_ids,
        enabled,
    )
    .await
}

/// Remove a skill directory from a project (and optional agent filter).
#[tauri::command]
pub async fn remove_skill_from_project_cmd(
    project_path: String,
    skill_name: String,
    agent_ids: Option<Vec<String>>,
    skill_id: Option<String>,
    state: State<'_, crate::AppStateWrapper>,
) -> Result<(), AppError> {
    remove_skill_from_project(state.inner(), project_path, skill_name, agent_ids, skill_id).await
}
