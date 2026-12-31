//! MCP 服务器部署：JSON / TOML 配置的读写与合并。

use std::path::Path;

use super::core::ResourceDeployer;
use super::paths::{mcp_format, mcp_path};
use super::types::ResourceDeployResult;
use crate::library::skill::types::McpServerRecord;
use crate::AppError;

impl ResourceDeployer {
    // ── MCP Deployment ─────────────────────────────────────────────────────

    /// Deploy an MCP server to an agent's configuration file.
    ///
    /// Reads the existing config (JSON or TOML based on the plugin's
    /// `paths.mcp.format`), merges the server definition, and writes it back.
    pub fn deploy_mcp(
        &self,
        server: &McpServerRecord,
        agent_id: &str,
        project_path: Option<&Path>,
    ) -> Result<ResourceDeployResult, AppError> {
        let config = self.agent_config(agent_id)?;

        if !config.deploy.supports_mcp() {
            return Err(AppError::InvalidInput(format!(
                "Agent '{agent_id}' does not support MCP"
            )));
        }

        let config_path = mcp_path(&config, project_path)?;
        let format = mcp_format(&config_path);

        // Ensure parent directory exists
        if let Some(parent) = config_path.parent() {
            std::fs::create_dir_all(parent).map_err(|e| {
                AppError::Io(format!(
                    "Failed to create parent dir for {:?}: {}",
                    config_path, e
                ))
            })?;
        }

        match format {
            "toml" => Self::merge_mcp_toml(&config_path, server),
            _ => Self::merge_mcp_json(&config_path, server),
        }?;

        Ok(ResourceDeployResult {
            success: true,
            target_path: config_path.to_string_lossy().to_string(),
            agent_id: agent_id.to_string(),
            resource_name: server.name.clone(),
            error: None,
        })
    }

    /// Read deployed MCP servers from an agent's config file.
    pub fn list_deployed_mcp(
        &self,
        agent_id: &str,
        project_path: Option<&Path>,
    ) -> Result<Vec<serde_json::Value>, AppError> {
        let config = self.agent_config(agent_id)?;
        let config_path = mcp_path(&config, project_path)?;

        if !config_path.exists() {
            return Ok(Vec::new());
        }

        let content = std::fs::read_to_string(&config_path).map_err(AppError::from)?;
        let format = mcp_format(&config_path);

        match format {
            "toml" => Self::read_mcp_toml(&content),
            _ => Self::read_mcp_json(&content),
        }
    }

    /// Remove an MCP server from an agent's configuration file.
    pub fn remove_mcp(
        &self,
        server_name: &str,
        agent_id: &str,
        project_path: Option<&Path>,
    ) -> Result<(), AppError> {
        let config = self.agent_config(agent_id)?;
        let config_path = mcp_path(&config, project_path)?;

        if !config_path.exists() {
            return Ok(());
        }

        let content = std::fs::read_to_string(&config_path).map_err(AppError::from)?;
        let format = mcp_format(&config_path);

        let updated = match format {
            "toml" => Self::remove_mcp_toml(&content, server_name),
            _ => Self::remove_mcp_json(&content, server_name),
        }?;

        std::fs::write(&config_path, updated).map_err(AppError::from)?;
        Ok(())
    }
}

impl ResourceDeployer {
    /// Resolve the `(type, url)` pair for a remote (http/sse) MCP server,
    /// returning an error when the URL is missing or empty.
    fn remote_url(server: &McpServerRecord) -> Result<(String, String), AppError> {
        let url = server
            .url
            .as_deref()
            .map(str::trim)
            .filter(|u| !u.is_empty())
            .ok_or_else(|| {
                AppError::InvalidInput(format!(
                    "URL is required for {} transport server '{}'",
                    server.transport, server.name
                ))
            })?;
        Ok((server.transport.clone(), url.to_string()))
    }

    /// Merge an MCP server into a JSON config file under the `mcpServers` key.
    fn merge_mcp_json(config_path: &Path, server: &McpServerRecord) -> Result<(), AppError> {
        let mut root: serde_json::Value = if config_path.exists() {
            let content = std::fs::read_to_string(config_path).map_err(AppError::from)?;
            if content.trim().is_empty() {
                serde_json::json!({})
            } else {
                serde_json::from_str(&content).map_err(|e| {
                    AppError::InvalidInput(format!("Failed to parse MCP config JSON: {e}"))
                })?
            }
        } else {
            serde_json::json!({})
        };

        let obj = root.as_object_mut().ok_or_else(|| {
            AppError::InvalidInput("MCP config root is not a JSON object".to_string())
        })?;

        let mcp_servers = obj
            .entry("mcpServers".to_string())
            .or_insert_with(|| serde_json::json!({}))
            .as_object_mut()
            .ok_or_else(|| AppError::InvalidInput("mcpServers is not a JSON object".to_string()))?;

        let args: Vec<serde_json::Value> =
            serde_json::from_str(&server.args_json).unwrap_or_default();
        let env: serde_json::Map<String, serde_json::Value> =
            serde_json::from_str(&server.env_json).unwrap_or_default();

        let server_def = if server.transport == "stdio" {
            serde_json::json!({
                "command": server.command,
                "args": args,
                "env": env,
            })
        } else {
            let (transport_type, url) = Self::remote_url(server)?;
            serde_json::json!({
                "type": transport_type,
                "url": url,
                "env": env,
            })
        };

        mcp_servers.insert(server.name.clone(), server_def);

        let output = serde_json::to_string_pretty(&root).map_err(AppError::from)?;
        std::fs::write(config_path, output).map_err(AppError::from)?;
        Ok(())
    }

    /// Read MCP server names from a JSON config file.
    fn read_mcp_json(content: &str) -> Result<Vec<serde_json::Value>, AppError> {
        if content.trim().is_empty() {
            return Ok(Vec::new());
        }
        let root: serde_json::Value = serde_json::from_str(content)
            .map_err(|e| AppError::InvalidInput(format!("Failed to parse MCP config JSON: {e}")))?;
        let mut result = Vec::new();
        if let Some(servers) = root.get("mcpServers").and_then(|v| v.as_object()) {
            for (name, def) in servers {
                result.push(serde_json::json!({
                    "name": name,
                    "command": def.get("command").and_then(|v| v.as_str()).unwrap_or(""),
                    "transport": def.get("type").and_then(|v| v.as_str()).unwrap_or("stdio"),
                    "url": def.get("url").and_then(|v| v.as_str()).unwrap_or(""),
                }));
            }
        }
        Ok(result)
    }

    /// Remove an MCP server from a JSON config string.
    fn remove_mcp_json(content: &str, server_name: &str) -> Result<String, AppError> {
        if content.trim().is_empty() {
            return Ok(content.to_string());
        }
        let mut root: serde_json::Value = serde_json::from_str(content)
            .map_err(|e| AppError::InvalidInput(format!("Failed to parse MCP config JSON: {e}")))?;
        if let Some(servers) = root.get_mut("mcpServers").and_then(|v| v.as_object_mut()) {
            servers.remove(server_name);
        }
        serde_json::to_string_pretty(&root).map_err(AppError::from)
    }

    /// Merge an MCP server into a TOML config file.
    fn merge_mcp_toml(config_path: &Path, server: &McpServerRecord) -> Result<(), AppError> {
        let mut root: toml::Value = if config_path.exists() {
            let content = std::fs::read_to_string(config_path).map_err(AppError::from)?;
            if content.trim().is_empty() {
                toml::Value::Table(toml::value::Table::new())
            } else {
                content.parse().map_err(|e| {
                    AppError::InvalidInput(format!("Failed to parse MCP config TOML: {e}"))
                })?
            }
        } else {
            toml::Value::Table(toml::value::Table::new())
        };

        let table = root.as_table_mut().ok_or_else(|| {
            AppError::InvalidInput("MCP config root is not a TOML table".to_string())
        })?;

        let mcp = table
            .entry("mcp".to_string())
            .or_insert_with(|| toml::Value::Table(toml::value::Table::new()))
            .as_table_mut()
            .ok_or_else(|| AppError::InvalidInput("[mcp] is not a TOML table".to_string()))?;

        let args: Vec<toml::Value> = serde_json::from_str(&server.args_json)
            .ok()
            .and_then(|v: Vec<serde_json::Value>| {
                v.into_iter()
                    .map(|i| toml::Value::String(i.as_str().unwrap_or("").to_string()))
                    .collect::<Vec<_>>()
                    .into()
            })
            .unwrap_or_default();

        let mut server_table = toml::value::Table::new();
        if server.transport == "stdio" {
            server_table.insert(
                "command".to_string(),
                toml::Value::String(server.command.clone()),
            );
            if !args.is_empty() {
                server_table.insert("args".to_string(), toml::Value::Array(args));
            }
        } else {
            let (transport_type, url) = Self::remote_url(server)?;
            server_table.insert("type".to_string(), toml::Value::String(transport_type));
            server_table.insert("url".to_string(), toml::Value::String(url));
        }

        mcp.insert(server.name.clone(), toml::Value::Table(server_table));

        let output = toml::to_string_pretty(&root).map_err(|e| {
            AppError::InvalidInput(format!("Failed to serialize MCP config TOML: {e}"))
        })?;
        std::fs::write(config_path, output).map_err(AppError::from)?;
        Ok(())
    }

    /// Read MCP server names from a TOML config string.
    fn read_mcp_toml(content: &str) -> Result<Vec<serde_json::Value>, AppError> {
        if content.trim().is_empty() {
            return Ok(Vec::new());
        }
        let root: toml::Value = content
            .parse()
            .map_err(|e| AppError::InvalidInput(format!("Failed to parse MCP config TOML: {e}")))?;
        let mut result = Vec::new();
        if let Some(mcp) = root.get("mcp").and_then(|v| v.as_table()) {
            for (name, def) in mcp {
                if let Some(table) = def.as_table() {
                    result.push(serde_json::json!({
                        "name": name,
                        "command": table.get("command").and_then(|v| v.as_str()).unwrap_or(""),
                        "transport": table.get("type").and_then(|v| v.as_str()).unwrap_or("stdio"),
                        "url": table.get("url").and_then(|v| v.as_str()).unwrap_or(""),
                    }));
                }
            }
        }
        Ok(result)
    }

    /// Remove an MCP server from a TOML config string.
    fn remove_mcp_toml(content: &str, server_name: &str) -> Result<String, AppError> {
        if content.trim().is_empty() {
            return Ok(content.to_string());
        }
        let mut root: toml::Value = content
            .parse()
            .map_err(|e| AppError::InvalidInput(format!("Failed to parse MCP config TOML: {e}")))?;
        if let Some(mcp) = root.get_mut("mcp").and_then(|v| v.as_table_mut()) {
            mcp.remove(server_name);
        }
        toml::to_string_pretty(&root).map_err(|e| {
            AppError::InvalidInput(format!("Failed to serialize MCP config TOML: {e}"))
        })
    }
}
