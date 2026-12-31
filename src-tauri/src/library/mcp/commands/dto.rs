//! MCP 命令层共享的 DTO / 输入类型与 `McpServerRecord` → DTO 转换。

use serde::{Deserialize, Serialize};
use std::collections::HashMap;

use crate::library::skill::types::McpServerRecord;

/// MCP tag group DTO returned to the frontend.
#[derive(Debug, Clone, Serialize)]
pub struct McpTagGroupDto {
    /// Unique identifier.
    pub id: String,
    /// Display name.
    pub name: String,
    /// Optional description.
    pub description: Option<String>,
    /// Optional icon identifier.
    pub icon: Option<String>,
    /// Sort order for display.
    pub sort_order: i64,
    /// Number of servers in this group.
    pub server_count: i64,
}

/// MCP server deployment target DTO.
#[derive(Debug, Clone, Serialize)]
pub struct McpServerTargetDto {
    /// Unique identifier.
    pub id: String,
    /// MCP server identifier.
    pub server_id: String,
    /// Target agent key.
    pub agent_id: String,
    /// Absolute path to the agent's config file.
    pub target_path: String,
    /// Deployment status.
    pub status: String,
    /// Timestamp of last successful deployment.
    pub deployed_at: Option<i64>,
    /// Last error message.
    pub last_error: Option<String>,
}

/// MCP server DTO returned to the frontend.
#[derive(Debug, Clone, Serialize)]
pub struct McpServerDtoOut {
    /// Unique MCP server identifier.
    pub id: String,
    /// Display name.
    pub name: String,
    /// Optional description.
    pub description: Option<String>,
    /// Executable command.
    pub command: String,
    /// Remote endpoint URL for http/sse transports.
    pub url: Option<String>,
    /// Command arguments.
    pub args: Vec<serde_json::Value>,
    /// Environment variables.
    pub env: HashMap<String, String>,
    /// Transport type ("stdio" or "sse").
    pub transport: String,
    /// Scope ("global" or "project").
    pub scope: String,
    /// Project id when scope = "project".
    pub project_id: Option<String>,
    /// MCP Registry source when installed from marketplace.
    pub source_registry: Option<String>,
    /// Registry-unique name matching the marketplace entry.
    pub source_ref: Option<String>,
    /// Tag names.
    pub tags: Vec<String>,
    /// Whether enabled.
    pub enabled: bool,
    /// Usage counter.
    pub usage_count: i64,
    /// Timestamp of last use.
    pub last_used_at: Option<i64>,
    /// Creation timestamp.
    pub created_at: i64,
    /// Last update timestamp.
    pub updated_at: i64,
}

pub(crate) fn mcp_record_to_dto(s: &McpServerRecord) -> McpServerDtoOut {
    let args: Vec<serde_json::Value> = serde_json::from_str(&s.args_json).unwrap_or_default();
    let env: HashMap<String, String> = serde_json::from_str(&s.env_json).unwrap_or_default();
    McpServerDtoOut {
        id: s.id.clone(),
        name: s.name.clone(),
        description: s.description.clone(),
        command: s.command.clone(),
        url: s.url.clone(),
        args,
        env,
        transport: s.transport.clone(),
        scope: s.scope.clone(),
        project_id: s.project_id.clone(),
        source_registry: s.source_registry.clone(),
        source_ref: s.source_ref.clone(),
        tags: s.tags.clone(),
        enabled: s.enabled,
        usage_count: s.usage_count,
        last_used_at: s.last_used_at,
        created_at: s.created_at,
        updated_at: s.updated_at,
    }
}

/// Input for creating an MCP server.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateMcpServerInput {
    /// Display name.
    pub name: String,
    /// Optional description.
    pub description: Option<String>,
    /// Executable command.
    pub command: String,
    /// Remote endpoint URL for http/sse transports.
    pub url: Option<String>,
    /// Command arguments.
    pub args: Option<Vec<String>>,
    /// Environment variables.
    pub env: Option<HashMap<String, String>>,
    /// Transport type ("stdio" or "sse").
    pub transport: Option<String>,
    /// Scope ("global" or "project").
    pub scope: Option<String>,
    /// Project id when scope = "project".
    pub project_id: Option<String>,
    /// MCP Registry source (e.g. "registry.modelcontextprotocol.io") when installed from marketplace.
    pub source_registry: Option<String>,
    /// Registry-unique name (e.g. "io.github.modelcontextprotocol/filesystem") matching the source.
    pub source_ref: Option<String>,
    /// Tag names.
    pub tags: Option<Vec<String>>,
}
