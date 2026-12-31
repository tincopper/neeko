//! 库内技能 CRUD、文档读写与启用开关的服务实现。
//!
//! 命令层只保留参数接收与调度（红线 6）。

use std::path::PathBuf;
use std::sync::Arc;

use crate::common::runtime::run_blocking_result;
use crate::library::skill::dto::{
    skill_to_dto, CheckUpdateResult, ManagedSkillDtoOut, SkillDocumentDtoOut,
};
use crate::library::LibraryStore;
use crate::AppError;

use super::{enrich_skill_description, existing_skill_doc_path, read_skill_doc_from_dir};

/// Get all managed skills with their associated tags.
pub(in crate::library::skill) async fn get_managed_skills(
    store: Arc<LibraryStore>,
) -> Result<Vec<ManagedSkillDtoOut>, AppError> {
    run_blocking_result(move || {
        let skills = store.get_all_skills().map_err(AppError::from)?;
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

/// Get the documentation content (SKILL.md) for a skill.
pub(in crate::library::skill) async fn get_skill_document(
    skill_id: String,
    store: Arc<LibraryStore>,
) -> Result<SkillDocumentDtoOut, AppError> {
    run_blocking_result(move || {
        let skill = store
            .get_skill_by_id(&skill_id)
            .map_err(AppError::from)?
            .ok_or_else(|| AppError::NotFound("Skill not found".to_string()))?;
        read_skill_doc_from_dir(&PathBuf::from(&skill.central_path))
    })
    .await
}

/// Read SKILL.md (or fallback docs) from an arbitrary skill directory on disk.
pub(in crate::library::skill) async fn get_skill_document_at_path(
    path: String,
) -> Result<SkillDocumentDtoOut, AppError> {
    run_blocking_result(move || {
        let dir = PathBuf::from(&path);
        if !dir.is_dir() {
            return Err(AppError::NotFound(format!(
                "Skill directory not found: {}",
                path
            )));
        }
        read_skill_doc_from_dir(&dir)
    })
    .await
}

/// Save the documentation content (SKILL.md) for a skill.
pub(in crate::library::skill) async fn save_skill_document(
    skill_id: String,
    content: String,
    store: Arc<LibraryStore>,
) -> Result<(), AppError> {
    run_blocking_result(move || {
        let skill = store
            .get_skill_by_id(&skill_id)
            .map_err(AppError::from)?
            .ok_or_else(|| AppError::NotFound("Skill not found".to_string()))?;
        let dir = PathBuf::from(&skill.central_path);
        // 写回**读取命中的同一个文件**；目录里还没有任何文档时才新建 SKILL.md。
        let path = existing_skill_doc_path(&dir).unwrap_or_else(|| dir.join("SKILL.md"));
        std::fs::write(&path, content).map_err(AppError::from)
    })
    .await
}

/// Re-parse every managed skill's SKILL.md and write descriptions back to DB.
pub(in crate::library::skill) async fn refresh_skill_metadata(
    store: Arc<LibraryStore>,
) -> Result<u32, AppError> {
    run_blocking_result(move || {
        let skills = store.get_all_skills().map_err(AppError::from)?;
        let mut updated = 0u32;
        for mut s in skills {
            let path = PathBuf::from(&s.central_path);
            if !path.is_dir() {
                continue;
            }
            let meta = crate::library::skill::skill_metadata::parse_skill_md(&path);
            let mut dirty = false;
            if let Some(desc) = meta.description {
                if !desc.trim().is_empty() && s.description.as_deref() != Some(desc.as_str()) {
                    s.description = Some(desc);
                    dirty = true;
                }
            }
            if let Some(name) = meta.name {
                if let Some(sanitized) =
                    crate::library::skill::skill_metadata::sanitize_skill_name(&name)
                {
                    if !sanitized.is_empty() && s.name != sanitized {
                        // keep directory name as id path; only update display name if empty-ish
                        if s.name.trim().is_empty() {
                            s.name = sanitized;
                            dirty = true;
                        }
                    }
                }
            }
            if dirty {
                store.update_skill(&s).map_err(AppError::from)?;
                updated += 1;
            }
        }
        Ok(updated)
    })
    .await
}

/// Delete all managed skills and wipe the central skills directory (keeps tag groups).
pub(in crate::library::skill) async fn clear_all_managed_skills(
    store: Arc<LibraryStore>,
) -> Result<u32, AppError> {
    run_blocking_result(move || {
        let skills = store.get_all_skills().map_err(AppError::from)?;
        let n = u32::try_from(skills.len()).unwrap_or(0);
        for s in &skills {
            let path = PathBuf::from(&s.central_path);
            if path.is_dir() && path.starts_with(crate::library::skill::central_repo::skills_dir())
            {
                let _ = std::fs::remove_dir_all(&path);
            }
            store.delete_skill(&s.id).map_err(AppError::from)?;
        }
        // Ensure central dir exists after wipe
        let _ = crate::library::skill::central_repo::ensure_central_repo();
        Ok(n)
    })
    .await
}

/// Delete a managed skill and its central directory.
pub(in crate::library::skill) async fn delete_managed_skill(
    skill_id: String,
    store: Arc<LibraryStore>,
) -> Result<(), AppError> {
    run_blocking_result(move || {
        let skill = store
            .get_skill_by_id(&skill_id)
            .map_err(AppError::from)?
            .ok_or_else(|| AppError::NotFound("Skill not found".to_string()))?;
        let central = PathBuf::from(&skill.central_path);
        if central.exists() {
            std::fs::remove_dir_all(&central).ok();
        }
        store.delete_skill(&skill_id).map_err(AppError::from)
    })
    .await
}

/// Install a skill from a local filesystem path.
pub(in crate::library::skill) async fn install_local_skill(
    source_path: String,
    name: Option<String>,
    store: Arc<LibraryStore>,
) -> Result<ManagedSkillDtoOut, AppError> {
    run_blocking_result(move || {
        let path = std::path::PathBuf::from(&source_path);
        let result = crate::library::skill::installer::install_from_local(&path, name.as_deref())
            .map_err(AppError::from)?;
        let now = chrono::Utc::now().timestamp_millis();
        let id = uuid::Uuid::new_v4().to_string();
        let skill = crate::library::skill::types::SkillRecord {
            id: id.clone(),
            name: result.name.clone(),
            description: result.description.clone(),
            source_type: "local".to_string(),
            source_ref: Some(source_path),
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
            name: result.name,
            description: result.description,
            source_type: "local".to_string(),
            source_ref: None,
            source_ref_resolved: None,
            source_subpath: None,
            source_branch: None,
            source_revision: None,
            remote_revision: None,
            central_path: result.central_path.to_string_lossy().to_string(),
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

/// Create a new skill by writing a SKILL.md file in the central repository.
pub(in crate::library::skill) async fn create_skill(
    name: String,
    skill_content: String,
    store: Arc<LibraryStore>,
) -> Result<ManagedSkillDtoOut, AppError> {
    run_blocking_result(move || {
        let sanitized = crate::library::skill::skill_metadata::sanitize_skill_name(&name)
            .ok_or_else(|| AppError::InvalidInput(format!("Invalid skill name: {}", name)))?;

        let dest = crate::library::skill::central_repo::skills_dir().join(&sanitized);
        if dest.exists() {
            return Err(AppError::InvalidInput(format!(
                "Skill directory already exists: {}",
                sanitized
            )));
        }

        std::fs::create_dir_all(&dest).map_err(AppError::from)?;
        std::fs::write(dest.join("SKILL.md"), &skill_content).map_err(AppError::from)?;

        // Extract description from frontmatter if present
        let metadata = crate::library::skill::skill_metadata::parse_skill_md(&dest);
        let description = metadata.description;

        let hash =
            crate::library::skill::content_hash::hash_directory(&dest).map_err(AppError::from)?;

        let now = chrono::Utc::now().timestamp_millis();
        let id = uuid::Uuid::new_v4().to_string();
        let skill = crate::library::skill::types::SkillRecord {
            id: id.clone(),
            name: sanitized,
            description,
            source_type: "local".to_string(),
            source_ref: None,
            source_ref_resolved: None,
            source_subpath: None,
            source_branch: None,
            source_revision: None,
            remote_revision: None,
            central_path: dest.to_string_lossy().to_string(),
            content_hash: Some(hash),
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
            source_ref: None,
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

/// Check if a skill has updates available from its source.
pub(in crate::library::skill) async fn check_skill_update(
    skill_id: String,
    store: Arc<LibraryStore>,
) -> Result<CheckUpdateResult, AppError> {
    run_blocking_result(move || {
        let skill = store
            .get_skill_by_id(&skill_id)
            .map_err(AppError::from)?
            .ok_or_else(|| AppError::NotFound("Skill not found".to_string()))?;
        let status =
            crate::library::skill::installer::check_skill_update(&skill).map_err(AppError::from)?;
        match &status {
            crate::library::skill::types::UpdateStatus::UpToDate => Ok(CheckUpdateResult {
                status: "up_to_date".to_string(),
                remote_revision: None,
            }),
            crate::library::skill::types::UpdateStatus::UpdateAvailable { remote_revision } => {
                Ok(CheckUpdateResult {
                    status: "update_available".to_string(),
                    remote_revision: Some(remote_revision.clone()),
                })
            }
            crate::library::skill::types::UpdateStatus::Unsupported => Ok(CheckUpdateResult {
                status: "unsupported".to_string(),
                remote_revision: None,
            }),
            crate::library::skill::types::UpdateStatus::Unknown => Ok(CheckUpdateResult {
                status: "unknown".to_string(),
                remote_revision: None,
            }),
        }
    })
    .await
}

/// Update a skill by re-installing from its source.
pub(in crate::library::skill) async fn update_skill(
    skill_id: String,
    store: Arc<LibraryStore>,
) -> Result<ManagedSkillDtoOut, AppError> {
    run_blocking_result(move || {
        let skill = store
            .get_skill_by_id(&skill_id)
            .map_err(AppError::from)?
            .ok_or_else(|| AppError::NotFound("Skill not found".to_string()))?;
        let updated =
            crate::library::skill::installer::update_skill(&skill).map_err(AppError::from)?;
        store.update_skill(&updated).map_err(AppError::from)?;
        Ok(ManagedSkillDtoOut {
            id: updated.id,
            name: updated.name,
            description: updated.description,
            source_type: updated.source_type,
            source_ref: updated.source_ref,
            source_ref_resolved: updated.source_ref_resolved,
            source_subpath: updated.source_subpath,
            source_branch: updated.source_branch,
            source_revision: updated.source_revision,
            remote_revision: updated.remote_revision,
            central_path: updated.central_path,
            enabled: updated.enabled,
            status: updated.status,
            update_status: updated.update_status,
            last_checked_at: updated.last_checked_at,
            tags: vec![],
            created_at: updated.created_at,
            updated_at: updated.updated_at,
        })
    })
    .await
}

/// Enable or disable a managed library skill (global gate for future sync/deploy).
pub(in crate::library::skill) async fn set_managed_skill_enabled_cmd(
    skill_id: String,
    enabled: bool,
    store: Arc<LibraryStore>,
) -> Result<ManagedSkillDtoOut, AppError> {
    run_blocking_result(move || {
        let mut skill = store
            .get_skill_by_id(&skill_id)
            .map_err(AppError::from)?
            .ok_or_else(|| AppError::NotFound(format!("Skill '{}' not found", skill_id)))?;
        skill.enabled = enabled;
        skill.updated_at = chrono::Utc::now().timestamp_millis();
        store.update_skill(&skill).map_err(AppError::from)?;
        let tags = store
            .get_tags_map()
            .map_err(AppError::from)?
            .remove(&skill_id)
            .unwrap_or_default();
        Ok(skill_to_dto(skill, tags))
    })
    .await
}
