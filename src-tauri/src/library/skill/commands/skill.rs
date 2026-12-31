//! 库内技能 CRUD、文档读写与启用开关。
//!
//! 只做命令层（红线 6）：参数接收 → 校验 → 取 `State` → 调度 `service` → `map_err`。
//! 业务编排在 [`crate::library::skill::service`]（`commands/skill_service.rs`）。

use std::sync::Arc;

use tauri::State;

use crate::library::skill::dto::{CheckUpdateResult, ManagedSkillDtoOut, SkillDocumentDtoOut};
use crate::library::skill::service::{
    check_skill_update as check_skill_update_service,
    clear_all_managed_skills as clear_all_managed_skills_service,
    create_skill as create_skill_service, delete_managed_skill as delete_managed_skill_service,
    get_managed_skills as get_managed_skills_service,
    get_skill_document as get_skill_document_service,
    get_skill_document_at_path as get_skill_document_at_path_service,
    install_local_skill as install_local_skill_service,
    refresh_skill_metadata as refresh_skill_metadata_service,
    save_skill_document as save_skill_document_service,
    set_managed_skill_enabled_cmd as set_managed_skill_enabled_cmd_service,
    update_skill as update_skill_service,
};
use crate::library::LibraryStore;
use crate::AppError;

/// Get all managed skills with their associated tags.
///
/// If a skill row has no description, re-parse SKILL.md from `central_path`
/// and backfill the DB so the library card can show text.
#[tauri::command]
pub async fn get_managed_skills(
    store: State<'_, Arc<LibraryStore>>,
) -> Result<Vec<ManagedSkillDtoOut>, AppError> {
    get_managed_skills_service(store.inner().clone()).await
}

/// Get the documentation content (SKILL.md) for a skill.
#[tauri::command]
pub async fn get_skill_document(
    skill_id: String,
    store: State<'_, Arc<LibraryStore>>,
) -> Result<SkillDocumentDtoOut, AppError> {
    get_skill_document_service(skill_id, store.inner().clone()).await
}

/// Read SKILL.md (or fallback docs) from an arbitrary skill directory on disk.
///
/// Used for agent-local skills that are not managed in the central library.
#[tauri::command]
pub async fn get_skill_document_at_path(path: String) -> Result<SkillDocumentDtoOut, AppError> {
    get_skill_document_at_path_service(path).await
}

/// Save the documentation content (SKILL.md) for a skill.
///
/// 与 [`get_skill_document`] 对称：由后端从库内解析 `central_path` 后再落盘（技能目录不属任何
/// 项目/Workspace，不能借 `write_file_content` 的 Workspace 寻址）。
#[tauri::command]
pub async fn save_skill_document(
    skill_id: String,
    content: String,
    store: State<'_, Arc<LibraryStore>>,
) -> Result<(), AppError> {
    save_skill_document_service(skill_id, content, store.inner().clone()).await
}

/// Re-parse every managed skill's SKILL.md and write descriptions back to DB.
///
/// Returns how many skills received a non-empty description update.
#[tauri::command]
pub async fn refresh_skill_metadata(store: State<'_, Arc<LibraryStore>>) -> Result<u32, AppError> {
    refresh_skill_metadata_service(store.inner().clone()).await
}

/// Delete all managed skills and wipe the central skills directory (keeps tag groups).
#[tauri::command]
pub async fn clear_all_managed_skills(
    store: State<'_, Arc<LibraryStore>>,
) -> Result<u32, AppError> {
    clear_all_managed_skills_service(store.inner().clone()).await
}

/// Delete a managed skill and its central directory.
#[tauri::command]
pub async fn delete_managed_skill(
    skill_id: String,
    store: State<'_, Arc<LibraryStore>>,
) -> Result<(), AppError> {
    delete_managed_skill_service(skill_id, store.inner().clone()).await
}

/// Install a skill from a local filesystem path.
#[tauri::command]
pub async fn install_local_skill(
    source_path: String,
    name: Option<String>,
    store: State<'_, Arc<LibraryStore>>,
) -> Result<ManagedSkillDtoOut, AppError> {
    install_local_skill_service(source_path, name, store.inner().clone()).await
}

/// Create a new skill by writing a SKILL.md file in the central repository.
#[tauri::command]
pub async fn create_skill(
    name: String,
    skill_content: String,
    store: State<'_, Arc<LibraryStore>>,
) -> Result<ManagedSkillDtoOut, AppError> {
    create_skill_service(name, skill_content, store.inner().clone()).await
}

/// Check if a skill has updates available from its source.
#[tauri::command]
pub async fn check_skill_update(
    skill_id: String,
    store: State<'_, Arc<LibraryStore>>,
) -> Result<CheckUpdateResult, AppError> {
    check_skill_update_service(skill_id, store.inner().clone()).await
}

/// Update a skill by re-installing from its source.
#[tauri::command]
pub async fn update_skill(
    skill_id: String,
    store: State<'_, Arc<LibraryStore>>,
) -> Result<ManagedSkillDtoOut, AppError> {
    update_skill_service(skill_id, store.inner().clone()).await
}

/// Enable or disable a managed library skill (global gate for future sync/deploy).
///
/// Does **not** remove existing installs under agent or project skill dirs.
/// Disabled skills are skipped by tag-group sync and project apply.
#[tauri::command]
pub async fn set_managed_skill_enabled_cmd(
    skill_id: String,
    enabled: bool,
    store: State<'_, Arc<LibraryStore>>,
) -> Result<ManagedSkillDtoOut, AppError> {
    set_managed_skill_enabled_cmd_service(skill_id, enabled, store.inner().clone()).await
}
