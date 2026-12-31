//! MCP 连接探测命令（`test_mcp_server_cmd`）。

use serde::Serialize;
use std::collections::HashMap;
use std::sync::Arc;
use tauri::State;

use crate::common::runtime::run_blocking;
use crate::library::skill::types::McpServerRecord;
use crate::library::LibraryStore;
use crate::AppError;

/// Result of an MCP connection test.
#[derive(Debug, Serialize)]
pub struct McpTestResult {
    /// Whether the command was found.
    pub command_found: bool,
    /// The command that was checked.
    pub command: String,
    /// Optional message.
    pub message: String,
}

/// Test an MCP server connection.
#[tauri::command]
pub async fn test_mcp_server_cmd(
    id: String,
    store: State<'_, Arc<LibraryStore>>,
) -> Result<McpTestResult, AppError> {
    let store = store.inner().clone();
    let server = run_blocking(move || {
        store
            .get_mcp_server_by_id(&id)
            .map_err(|e| AppError::Unknown(e.to_string()))?
            .ok_or_else(|| AppError::NotFound(format!("MCP server not found: {id}")))
    })
    .await
    .map_err(|e| AppError::Unknown(format!("blocking task join error: {e}")))??;

    test_mcp_connection_logic(server).await
}

pub(crate) async fn test_mcp_connection_logic(
    server: McpServerRecord,
) -> Result<McpTestResult, AppError> {
    let env: HashMap<String, String> = serde_json::from_str(&server.env_json).unwrap_or_default();
    let args: Vec<String> = serde_json::from_str(&server.args_json).unwrap_or_default();

    let outcome = if server.transport == "http" {
        let url = server.url.as_deref().unwrap_or("");
        crate::library::mcp::mcp_probe::McpProbe::probe_http(url).await
    } else if server.transport == "sse" {
        let url = server.url.as_deref().unwrap_or("");
        crate::library::mcp::mcp_probe::McpProbe::probe_sse(url).await
    } else {
        crate::library::mcp::mcp_probe::McpProbe::probe_stdio(&server.command, &args, &env).await
    };

    Ok(McpTestResult {
        command_found: outcome.ok,
        command: String::new(),
        message: outcome.message,
    })
}
