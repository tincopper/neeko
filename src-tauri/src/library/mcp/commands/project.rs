//! 项目 ↔ MCP tag group 绑定命令。

use std::sync::Arc;
use tauri::State;

use crate::common::runtime::run_blocking_result;
use crate::library::mcp::commands::dto::McpTagGroupDto;
use crate::library::LibraryStore;
use crate::AppError;

/// Get MCP tag group bindings for a project.
#[tauri::command]
pub async fn get_project_mcp_tag_groups_cmd(
    project_id: String,
    store: State<'_, Arc<LibraryStore>>,
) -> Result<Vec<McpTagGroupDto>, AppError> {
    let store = store.inner().clone();
    run_blocking_result(move || {
        let tg_ids = store
            .get_project_mcp_tag_groups(&project_id)
            .map_err(AppError::from)?;
        let mut dtos = Vec::new();
        for tg_id in &tg_ids {
            if let Some(g) = store
                .get_mcp_tag_group_by_id(tg_id)
                .map_err(AppError::from)?
            {
                let server_ids = store
                    .get_servers_for_mcp_tag_group(tg_id)
                    .map_err(AppError::from)?;
                dtos.push(McpTagGroupDto {
                    id: g.id,
                    name: g.name,
                    description: g.description,
                    icon: g.icon,
                    sort_order: g.sort_order,
                    server_count: i64::try_from(server_ids.len()).unwrap_or(i64::MAX),
                });
            }
        }
        Ok(dtos)
    })
    .await
}

/// Set MCP tag group bindings for a project (atomic replace).
#[tauri::command]
pub async fn set_project_mcp_tag_groups_cmd(
    project_id: String,
    tag_group_ids: Vec<String>,
    store: State<'_, Arc<LibraryStore>>,
) -> Result<(), AppError> {
    let store = store.inner().clone();
    run_blocking_result(move || {
        store
            .set_project_mcp_tag_groups(&project_id, &tag_group_ids)
            .map_err(AppError::from)
    })
    .await
}

/// Add a single MCP tag group binding to a project.
#[tauri::command]
pub async fn add_project_mcp_tag_group_cmd(
    project_id: String,
    tag_group_id: String,
    store: State<'_, Arc<LibraryStore>>,
) -> Result<(), AppError> {
    let store = store.inner().clone();
    run_blocking_result(move || {
        store
            .insert_project_mcp_tag_group(&project_id, &tag_group_id)
            .map_err(AppError::from)
    })
    .await
}

/// Remove a single MCP tag group binding from a project.
#[tauri::command]
pub async fn remove_project_mcp_tag_group_cmd(
    project_id: String,
    tag_group_id: String,
    store: State<'_, Arc<LibraryStore>>,
) -> Result<(), AppError> {
    let store = store.inner().clone();
    run_blocking_result(move || {
        store
            .delete_project_mcp_tag_group(&project_id, &tag_group_id)
            .map_err(AppError::from)
    })
    .await
}

/// Get all project MCP tag group counts.
#[tauri::command]
pub async fn get_all_project_mcp_tag_group_counts_cmd(
    store: State<'_, Arc<LibraryStore>>,
) -> Result<Vec<(String, i64)>, AppError> {
    let store = store.inner().clone();
    run_blocking_result(move || {
        store
            .get_all_project_mcp_tag_group_counts()
            .map_err(AppError::from)
    })
    .await
}
