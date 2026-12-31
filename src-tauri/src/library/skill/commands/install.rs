//! Git 仓库安装预览 / 确认 / 取消。
//!
//! 只做命令层（红线 6）：参数接收 → 校验 → 取 `State` → 调度 `service` → `map_err`。
//! 业务编排在 [`crate::library::skill::service`]（`commands/install_service.rs`）。

use std::sync::Arc;

use tauri::State;

use crate::library::skill::dto::{ConfirmGitInstallInput, GitSkillPreviewDto, ManagedSkillDtoOut};
use crate::library::skill::service::{
    cancel_git_preview as cancel_git_preview_service,
    confirm_git_install as confirm_git_install_service,
    preview_git_install as preview_git_install_service,
};
use crate::library::LibraryStore;
use crate::AppError;

/// Preview a git repository to see what skills are available for installation.
#[tauri::command]
pub async fn preview_git_install(
    clone_url: String,
    branch: Option<String>,
    subpath: Option<String>,
) -> Result<GitSkillPreviewDto, AppError> {
    preview_git_install_service(clone_url, branch, subpath).await
}

/// Confirm and complete a git-based skill installation (preview stays open for multi-install).
#[tauri::command]
pub async fn confirm_git_install(
    input: ConfirmGitInstallInput,
    store: State<'_, Arc<LibraryStore>>,
) -> Result<ManagedSkillDtoOut, AppError> {
    confirm_git_install_service(input, store.inner().clone()).await
}

/// Cancel a git installation preview and clean up the cloned repository.
#[tauri::command]
pub async fn cancel_git_preview(preview_id: String) -> Result<(), AppError> {
    cancel_git_preview_service(preview_id).await
}
