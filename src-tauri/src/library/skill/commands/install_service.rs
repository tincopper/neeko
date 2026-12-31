//! Git 仓库安装预览 / 确认 / 取消的服务实现。
//!
//! 命令层只保留参数接收与调度（红线 6）。

use std::sync::Arc;

use crate::common::runtime::run_blocking_result;
use crate::library::skill::dto::{ConfirmGitInstallInput, GitSkillPreviewDto, ManagedSkillDtoOut};
use crate::library::skill::paths::normalize_git_clone_url;
use crate::library::LibraryStore;
use crate::AppError;

/// Preview a git repository to see what skills are available for installation.
pub(in crate::library::skill) async fn preview_git_install(
    clone_url: String,
    branch: Option<String>,
    subpath: Option<String>,
) -> Result<GitSkillPreviewDto, AppError> {
    let normalized = normalize_git_clone_url(&clone_url);
    // preview 内部执行 git clone（网络操作 + 同步命令执行），必须放入 blocking 线程池。
    let preview_id = run_blocking_result(move || {
        crate::library::skill::installer::preview_git_install(
            &normalized,
            branch.as_deref(),
            subpath.as_deref(),
        )
        .map_err(AppError::from)
    })
    .await?;
    let preview = crate::library::skill::installer::get_preview(&preview_id)
        .ok_or_else(|| AppError::NotFound("Preview not found".to_string()))?;
    Ok(GitSkillPreviewDto {
        id: preview.id,
        clone_url: preview.clone_url,
        branch: preview.branch,
        available_skills: preview.available_skills,
    })
}

/// Confirm and complete a git-based skill installation (preview stays open for multi-install).
pub(in crate::library::skill) async fn confirm_git_install(
    input: ConfirmGitInstallInput,
    store: Arc<LibraryStore>,
) -> Result<ManagedSkillDtoOut, AppError> {
    run_blocking_result(move || {
        let confirmed = crate::library::skill::installer::confirm_git_install(
            &input.preview_id,
            &input.selected_path,
            input.name.as_deref(),
        )
        .map_err(AppError::from)?;
        let result = confirmed.install;
        let now = chrono::Utc::now().timestamp_millis();
        let id = uuid::Uuid::new_v4().to_string();
        let skill = crate::library::skill::types::SkillRecord {
            id: id.clone(),
            name: result.name.clone(),
            description: result.description.clone(),
            source_type: "git".to_string(),
            source_ref: Some(confirmed.clone_url.clone()),
            source_ref_resolved: Some(confirmed.clone_url.clone()),
            source_subpath: confirmed.source_subpath.clone(),
            source_branch: confirmed.branch.clone(),
            source_revision: confirmed.source_revision.clone(),
            remote_revision: confirmed.source_revision.clone(),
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
            source_type: "git".to_string(),
            source_ref: Some(confirmed.clone_url.clone()),
            source_ref_resolved: Some(confirmed.clone_url.clone()),
            source_subpath: confirmed.source_subpath.clone(),
            source_branch: confirmed.branch,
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

/// Cancel a git installation preview and clean up the cloned repository.
pub(in crate::library::skill) async fn cancel_git_preview(
    preview_id: String,
) -> Result<(), AppError> {
    crate::library::skill::installer::cancel_git_preview(&preview_id).map_err(AppError::from)
}
