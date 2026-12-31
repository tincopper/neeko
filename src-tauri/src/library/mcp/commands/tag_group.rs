//! MCP tag group 命令与「server ↔ 工具」开关。

use std::sync::Arc;
use tauri::State;

use crate::common::runtime::run_blocking_result;
use crate::library::mcp::commands::dto::{mcp_record_to_dto, McpServerDtoOut, McpTagGroupDto};
use crate::library::mcp::types::McpTagGroupRecord;
use crate::library::LibraryStore;
use crate::AppError;

/// Get all MCP tag groups with server counts.
#[tauri::command]
pub async fn get_mcp_tag_groups(
    store: State<'_, Arc<LibraryStore>>,
) -> Result<Vec<McpTagGroupDto>, AppError> {
    let store = store.inner().clone();
    run_blocking_result(move || {
        let groups = store.get_all_mcp_tag_groups().map_err(AppError::from)?;
        let mut dtos: Vec<McpTagGroupDto> = Vec::new();
        for g in groups {
            let server_ids = store
                .get_servers_for_mcp_tag_group(&g.id)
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
        Ok(dtos)
    })
    .await
}

/// Create a new MCP tag group.
#[tauri::command]
pub async fn create_mcp_tag_group(
    name: String,
    description: Option<String>,
    icon: Option<String>,
    store: State<'_, Arc<LibraryStore>>,
) -> Result<McpTagGroupDto, AppError> {
    let store = store.inner().clone();
    run_blocking_result(move || {
        let id = uuid::Uuid::new_v4().to_string();
        let now = chrono::Utc::now().timestamp_millis();
        let group = McpTagGroupRecord {
            id: id.clone(),
            name,
            description,
            icon,
            sort_order: 0,
            created_at: now,
            updated_at: now,
        };
        store.insert_mcp_tag_group(&group).map_err(AppError::from)?;
        Ok(McpTagGroupDto {
            id,
            name: group.name,
            description: group.description,
            icon: group.icon,
            sort_order: 0,
            server_count: 0,
        })
    })
    .await
}

/// Delete an MCP tag group.
#[tauri::command]
pub async fn delete_mcp_tag_group_cmd(
    id: String,
    store: State<'_, Arc<LibraryStore>>,
) -> Result<(), AppError> {
    let store = store.inner().clone();
    run_blocking_result(move || store.delete_mcp_tag_group(&id).map_err(AppError::from)).await
}

/// Update an MCP tag group.
#[tauri::command]
pub async fn update_mcp_tag_group_cmd(
    id: String,
    name: Option<String>,
    description: Option<String>,
    icon: Option<String>,
    store: State<'_, Arc<LibraryStore>>,
) -> Result<McpTagGroupDto, AppError> {
    let store = store.inner().clone();
    run_blocking_result(move || {
        let mut group = store
            .get_mcp_tag_group_by_id(&id)
            .map_err(AppError::from)?
            .ok_or_else(|| AppError::NotFound(format!("MCP tag group not found: {id}")))?;
        if let Some(n) = name {
            group.name = n;
        }
        if let Some(d) = description {
            group.description = Some(d);
        }
        if let Some(i) = icon {
            group.icon = Some(i);
        }
        store
            .update_mcp_tag_group(
                &id,
                &group.name,
                group.description.as_deref(),
                group.icon.as_deref(),
            )
            .map_err(AppError::from)?;
        let server_ids = store
            .get_servers_for_mcp_tag_group(&id)
            .map_err(AppError::from)?;
        Ok(McpTagGroupDto {
            id: group.id,
            name: group.name,
            description: group.description,
            icon: group.icon,
            sort_order: group.sort_order,
            server_count: i64::try_from(server_ids.len()).unwrap_or(i64::MAX),
        })
    })
    .await
}

/// Reorder MCP tag groups.
#[tauri::command]
pub async fn reorder_mcp_tag_groups_cmd(
    ids: Vec<String>,
    store: State<'_, Arc<LibraryStore>>,
) -> Result<(), AppError> {
    let store = store.inner().clone();
    run_blocking_result(move || store.reorder_mcp_tag_groups(&ids).map_err(AppError::from)).await
}

/// Add a server to an MCP tag group.
#[tauri::command]
pub async fn add_server_to_mcp_tag_group_cmd(
    tag_group_id: String,
    server_id: String,
    store: State<'_, Arc<LibraryStore>>,
) -> Result<(), AppError> {
    let store = store.inner().clone();
    run_blocking_result(move || {
        store
            .add_server_to_mcp_tag_group(&tag_group_id, &server_id)
            .map_err(AppError::from)
    })
    .await
}

/// Remove a server from an MCP tag group.
#[tauri::command]
pub async fn remove_server_from_mcp_tag_group_cmd(
    tag_group_id: String,
    server_id: String,
    store: State<'_, Arc<LibraryStore>>,
) -> Result<(), AppError> {
    let store = store.inner().clone();
    run_blocking_result(move || {
        store
            .remove_server_from_mcp_tag_group(&tag_group_id, &server_id)
            .map_err(AppError::from)
    })
    .await
}

/// Get servers for an MCP tag group.
#[tauri::command]
pub async fn get_servers_for_mcp_tag_group_cmd(
    tag_group_id: String,
    store: State<'_, Arc<LibraryStore>>,
) -> Result<Vec<McpServerDtoOut>, AppError> {
    let store = store.inner().clone();
    run_blocking_result(move || {
        let server_ids = store
            .get_servers_for_mcp_tag_group(&tag_group_id)
            .map_err(AppError::from)?;
        let mut servers = Vec::new();
        for sid in &server_ids {
            if let Some(s) = store.get_mcp_server_by_id(sid).map_err(AppError::from)? {
                servers.push(mcp_record_to_dto(&s));
            }
        }
        Ok(servers)
    })
    .await
}

/// Set the agent toggle for a server in a tag group.
#[tauri::command]
pub async fn set_mcp_server_agent_toggle_cmd(
    tag_group_id: String,
    server_id: String,
    agent_id: String,
    enabled: bool,
    store: State<'_, Arc<LibraryStore>>,
) -> Result<(), AppError> {
    let store = store.inner().clone();
    run_blocking_result(move || {
        store
            .set_mcp_server_agent_toggle(&tag_group_id, &server_id, &agent_id, enabled)
            .map_err(AppError::from)
    })
    .await
}
