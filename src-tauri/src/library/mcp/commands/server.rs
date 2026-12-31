//! MCP server CRUD 命令。

use std::sync::Arc;
use tauri::State;

use crate::common::runtime::run_blocking_result;
use crate::library::mcp::commands::dto::{
    mcp_record_to_dto, CreateMcpServerInput, McpServerDtoOut,
};
use crate::library::skill::types::McpServerRecord;
use crate::library::LibraryStore;
use crate::AppError;

/// List all MCP servers.
#[tauri::command]
pub async fn list_mcp_servers(
    store: State<'_, Arc<LibraryStore>>,
) -> Result<Vec<McpServerDtoOut>, AppError> {
    let store = store.inner().clone();
    run_blocking_result(move || {
        let servers = store.get_all_mcp_servers().map_err(AppError::from)?;
        Ok(servers.into_iter().map(|s| mcp_record_to_dto(&s)).collect())
    })
    .await
}

/// Get a single MCP server by ID.
#[tauri::command]
pub async fn get_mcp_server(
    id: String,
    store: State<'_, Arc<LibraryStore>>,
) -> Result<McpServerDtoOut, AppError> {
    let store = store.inner().clone();
    run_blocking_result(move || {
        let server = store
            .get_mcp_server_by_id(&id)
            .map_err(AppError::from)?
            .ok_or_else(|| AppError::NotFound(format!("MCP server not found: {id}")))?;
        Ok(mcp_record_to_dto(&server))
    })
    .await
}

/// Create a new MCP server.
#[tauri::command]
pub async fn save_mcp_server(
    input: CreateMcpServerInput,
    store: State<'_, Arc<LibraryStore>>,
) -> Result<McpServerDtoOut, AppError> {
    let store = store.inner().clone();
    run_blocking_result(move || {
        let now = chrono::Utc::now().timestamp_millis();
        let id = uuid::Uuid::new_v4().to_string();
        let args_json = serde_json::to_string(&input.args.unwrap_or_default())
            .unwrap_or_else(|_| "[]".to_string());
        let env_json = serde_json::to_string(&input.env.unwrap_or_default())
            .unwrap_or_else(|_| "{}".to_string());
        let server = McpServerRecord {
            id,
            name: input.name.clone(),
            description: input.description.clone(),
            command: input.command.clone(),
            url: input.url.clone(),
            args_json,
            env_json,
            transport: input.transport.unwrap_or_else(|| "stdio".to_string()),
            scope: input.scope.unwrap_or_else(|| "global".to_string()),
            project_id: input.project_id.clone(),
            source_registry: input.source_registry.clone(),
            source_ref: input.source_ref.clone(),
            tags: input.tags.unwrap_or_default(),
            enabled: true,
            usage_count: 0,
            last_used_at: None,
            created_at: now,
            updated_at: now,
        };
        store.insert_mcp_server(&server).map_err(AppError::from)?;
        Ok(mcp_record_to_dto(&server))
    })
    .await
}

/// Update an existing MCP server.
#[tauri::command]
pub async fn update_mcp_server_cmd(
    id: String,
    input: CreateMcpServerInput,
    store: State<'_, Arc<LibraryStore>>,
) -> Result<McpServerDtoOut, AppError> {
    let store = store.inner().clone();
    run_blocking_result(move || {
        let mut server = store
            .get_mcp_server_by_id(&id)
            .map_err(AppError::from)?
            .ok_or_else(|| AppError::NotFound(format!("MCP server not found: {id}")))?;
        server.name = input.name;
        server.description = input.description;
        server.command = input.command;
        if let Some(url) = input.url {
            server.url = Some(url);
        }
        if let Some(args) = input.args {
            server.args_json = serde_json::to_string(&args).unwrap_or_else(|_| "[]".to_string());
        }
        if let Some(env) = input.env {
            server.env_json = serde_json::to_string(&env).unwrap_or_else(|_| "{}".to_string());
        }
        if let Some(transport) = input.transport {
            server.transport = transport;
        }
        if let Some(scope) = input.scope {
            server.scope = scope;
        }
        server.project_id = input.project_id;
        server.source_registry = input.source_registry;
        server.source_ref = input.source_ref;
        if let Some(tags) = input.tags {
            server.tags = tags;
        }
        store.update_mcp_server(&server).map_err(AppError::from)?;
        Ok(mcp_record_to_dto(&server))
    })
    .await
}

/// Delete an MCP server by ID.
#[tauri::command]
pub async fn delete_mcp_server_cmd(
    id: String,
    store: State<'_, Arc<LibraryStore>>,
) -> Result<(), AppError> {
    let store = store.inner().clone();
    run_blocking_result(move || store.delete_mcp_server(&id).map_err(AppError::from)).await
}
