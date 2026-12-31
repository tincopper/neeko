//! 部署器核心状态与 agent 能力查询。

use crate::agent::builtin::builtin_configs;
use crate::common::agent::types::AgentConfig;
use crate::AppError;

use super::types::AgentCapabilitiesDto;

/// Unified deployer for MCP servers and Commands.
///
/// 目标路径来自 `AgentConfig.deploy`（DeploySpec 模板），经 `AgentProvider`
/// 解析；格式（JSON/TOML）由目标文件扩展名推断。
pub struct ResourceDeployer {
    /// 部署目标 config 列表（默认内置，可注入供测试）。
    agents: Vec<AgentConfig>,
}

impl ResourceDeployer {
    /// 按 id 解析部署目标 config。
    pub(super) fn agent_config(&self, agent_id: &str) -> Result<AgentConfig, AppError> {
        self.agents
            .iter()
            .find(|c| c.id == agent_id)
            .cloned()
            .ok_or_else(|| AppError::NotFound(format!("Agent not found: {agent_id}")))
    }
}

impl ResourceDeployer {
    /// Create a new ResourceDeployer（内置 agent 作为部署目标）。
    #[must_use]
    pub fn new() -> Self {
        Self {
            agents: builtin_configs(),
        }
    }

    /// Create a ResourceDeployer with custom agent configs（供测试注入）。
    #[must_use]
    pub const fn with_agents(agents: Vec<AgentConfig>) -> Self {
        Self { agents }
    }
}

impl ResourceDeployer {
    // ── Agent capabilities ──────────────────────────────────────────────────
    /// Get the capabilities of an agent（部署能力，来自 `config.deploy`）。
    #[must_use]
    pub fn agent_capabilities(&self, agent_id: &str) -> Option<AgentCapabilitiesDto> {
        let config = self.agent_config(agent_id).ok()?;
        Some(AgentCapabilitiesDto {
            agent_id: config.id.clone(),
            agent_name: config.name.clone(),
            supports_mcp: config.deploy.supports_mcp(),
            supports_commands: config.deploy.supports_commands(),
            mcp_transports: vec!["stdio".into(), "sse".into(), "http".into()],
            commands_format: Some("markdown".into()),
            mcp_path: config.deploy.mcp_config.clone().unwrap_or_default(),
            commands_path: config.deploy.commands.unwrap_or_default(),
        })
    }

    /// List all agent IDs that support a given capability.
    #[must_use]
    pub fn agents_supporting(&self, capability: &str) -> Vec<String> {
        builtin_configs()
            .into_iter()
            .filter(|c| match capability {
                "mcp" => c.deploy.supports_mcp(),
                "commands" => c.deploy.supports_commands(),
                _ => false,
            })
            .map(|c| c.id)
            .collect()
    }
}

impl Default for ResourceDeployer {
    fn default() -> Self {
        Self::new()
    }
}
