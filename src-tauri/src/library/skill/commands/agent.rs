//! Agent 全局技能目录：扫描、导入、部署与移除。
//!
//! 只做命令层（红线 6）：参数接收 → 校验 → 取 `State` → 调度 `service` → `map_err`。
//! 业务编排在 [`crate::library::skill::service`]（`commands/agent_service.rs`）。

use std::sync::Arc;

use tauri::State;

use crate::library::skill::dto::{AgentSkillGroupDto, DiscoveredSkillDto, ManagedSkillDtoOut};
use crate::library::skill::service::{
    collect_agent_skills as get_agent_skills_service,
    import_discovered_skill as import_discovered_skill_service,
    import_skill_to_agent_cmd as import_skill_to_agent_cmd_service,
    remove_skill_from_agent_cmd as remove_skill_from_agent_cmd_service,
    scan_local_skills as scan_local_skills_service,
};
use crate::library::LibraryStore;
use crate::AppError;

/// Scan all tool directories for unmanaged skills.
#[tauri::command]
pub async fn scan_local_skills(
    store: State<'_, Arc<LibraryStore>>,
    state: tauri::State<'_, crate::AppStateWrapper>,
) -> Result<Vec<DiscoveredSkillDto>, AppError> {
    scan_local_skills_service(store.inner().clone(), state.inner()).await
}

/// Import a discovered skill into the central repository.
#[tauri::command]
pub async fn import_discovered_skill(
    discovered_path: String,
    name: Option<String>,
    store: State<'_, Arc<LibraryStore>>,
) -> Result<ManagedSkillDtoOut, AppError> {
    import_discovered_skill_service(discovered_path, name, store.inner().clone()).await
}

/// Get skills found in each agent's skills directory, grouped by agent.
///
/// Scans each enabled agent's `skill_path` on disk for skill directories.
/// Skills that are symlinks to the central repository are marked as managed.
#[tauri::command]
pub async fn get_agent_skills_cmd(
    state: State<'_, crate::AppStateWrapper>,
) -> Result<Vec<AgentSkillGroupDto>, AppError> {
    get_agent_skills_service(state.inner()).await
}

/// Deploy a managed skill from the central library to an agent's skills directory.
///
/// Creates a symlink in the agent's `skill_path` pointing to the skill's
/// central repository path. Records the deployment in the `skill_targets` table.
#[tauri::command]
pub async fn import_skill_to_agent_cmd(
    skill_id: String,
    agent_id: String,
    state: State<'_, crate::AppStateWrapper>,
) -> Result<(), AppError> {
    import_skill_to_agent_cmd_service(skill_id, agent_id, state.inner()).await
}

/// Remove a skill from an agent's skills directory (unlink symlink/copy + drop target record).
///
/// - Managed skills: remove disk entry under the agent skill path and delete skill_targets row.
/// - Local-only skills (not managed): remove the directory/symlink on disk only.
#[tauri::command]
pub async fn remove_skill_from_agent_cmd(
    agent_id: String,
    skill_path: String,
    skill_id: Option<String>,
    state: State<'_, crate::AppStateWrapper>,
) -> Result<(), AppError> {
    remove_skill_from_agent_cmd_service(agent_id, skill_path, skill_id, state.inner()).await
}
