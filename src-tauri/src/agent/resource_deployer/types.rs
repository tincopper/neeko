//! 部署器数据类型：资源种类、部署结果与 agent 能力 DTO。

use serde::Serialize;

/// Supported resource kinds for deployment.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ResourceKind {
    /// MCP server configuration.
    Mcp,
    /// Slash command (markdown file).
    Command,
}
impl ResourceKind {
    /// Returns the string representation of the resource kind.
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Mcp => "mcp",
            Self::Command => "command",
        }
    }
}

/// Result of a deploy operation.
#[derive(Debug, Clone, Serialize)]
pub struct ResourceDeployResult {
    /// Whether the operation succeeded.
    pub success: bool,
    /// The target path that was written.
    pub target_path: String,
    /// The plugin/agent ID the resource was deployed to.
    pub agent_id: String,
    /// The resource name.
    pub resource_name: String,
    /// Error message if failed.
    pub error: Option<String>,
}

/// DTO describing an agent's resource capabilities.
#[derive(Debug, Clone, Serialize)]
pub struct AgentCapabilitiesDto {
    /// Agent identifier.
    pub agent_id: String,
    /// Human-readable agent name.
    pub agent_name: String,
    /// Whether the agent supports MCP servers.
    pub supports_mcp: bool,
    /// Whether the agent supports slash commands.
    pub supports_commands: bool,
    /// MCP transport types supported (e.g., "sse", "stdio").
    pub mcp_transports: Vec<String>,
    /// Command format if commands are supported.
    pub commands_format: Option<String>,
    /// Filesystem path where MCP configuration is written.
    pub mcp_path: String,
    /// Filesystem path where command files are written.
    pub commands_path: String,
}
