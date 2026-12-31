//! skills.sh 市场：榜单、搜索与安装。
//!
//! 只做命令层（红线 6）：参数接收 → 校验 → 取 `State` → 调度 `service` → `map_err`。
//! 业务编排在 [`crate::library::skill::service`]（`commands/marketplace_service.rs`）。

use std::sync::Arc;

use tauri::State;

use crate::library::skill::dto::{ManagedSkillDtoOut, SkillsShSkillDto};
use crate::library::skill::service::{
    fetch_leaderboard as fetch_leaderboard_service,
    install_from_skillssh as install_from_skillssh_service,
    search_skillssh as search_skillssh_service,
};
use crate::library::LibraryStore;

/// Fetch the skills.sh leaderboard (all-time, trending, or hot).
#[tauri::command]
pub async fn fetch_leaderboard(
    board: String,
    store: State<'_, Arc<LibraryStore>>,
) -> Result<Vec<SkillsShSkillDto>, String> {
    fetch_leaderboard_service(store.inner().clone(), board).await
}

/// Search skills.sh marketplace for skills matching a query.
#[tauri::command]
pub async fn search_skillssh(
    query: String,
    limit: Option<usize>,
    store: State<'_, Arc<LibraryStore>>,
) -> Result<Vec<SkillsShSkillDto>, String> {
    search_skillssh_service(store.inner().clone(), query, limit).await
}

/// Install a skill from skills.sh by cloning its GitHub repository.
#[tauri::command]
pub async fn install_from_skillssh(
    source: String,
    skill_id: String,
    store: State<'_, Arc<LibraryStore>>,
    app_handle: tauri::AppHandle,
) -> Result<ManagedSkillDtoOut, String> {
    install_from_skillssh_service(store.inner().clone(), source, skill_id, app_handle).await
}
