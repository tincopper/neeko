//! 部署命令：MCP server / command 到 agent 配置或命令目录。

use serde::{Deserialize, Serialize};
use std::sync::Arc;
use tauri::State;

use crate::agent::resource_deployer::ResourceDeployer;
use crate::common::runtime::run_blocking_result;
use crate::library::LibraryStore;
use crate::AppError;

/// Input for deploying an MCP server to an agent.
#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeployMcpInput {
    /// MCP server ID.
    pub mcp_id: String,
    /// Target agent ID.
    pub agent_id: String,
    /// Optional project path for project-level deployment.
    pub project_path: Option<String>,
}

/// Deploy an MCP server to an agent's configuration file.
#[tauri::command]
pub async fn deploy_mcp_to_agent(
    input: DeployMcpInput,
    store: State<'_, Arc<LibraryStore>>,
) -> Result<(), AppError> {
    let store = store.inner().clone();
    let server = run_blocking_result(move || {
        store
            .get_mcp_server_by_id(&input.mcp_id)
            .map_err(AppError::from)?
            .ok_or_else(|| AppError::NotFound(format!("MCP server not found: {}", input.mcp_id)))
    })
    .await?;

    let project = input.project_path.as_deref().map(std::path::Path::new);
    let deployer = ResourceDeployer::new();
    deployer.deploy_mcp(&server, &input.agent_id, project)?;
    Ok(())
}

/// Result of listing deployed MCP servers from an agent's config file.
#[derive(Debug, Serialize)]
pub struct DeployedMcpDto {
    /// Agent ID.
    pub agent_id: String,
    /// MCP servers found in the agent's config file.
    pub servers: Vec<serde_json::Value>,
}

/// List deployed MCP servers for a given agent (reads from disk).
#[tauri::command]
pub fn list_deployed_mcp(
    agent_id: String,
    project_path: Option<String>,
) -> Result<Vec<serde_json::Value>, AppError> {
    let project = project_path.as_deref().map(std::path::Path::new);
    let deployer = ResourceDeployer::new();
    deployer.list_deployed_mcp(&agent_id, project)
}

/// Input for removing a deployed MCP server.
#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoveDeployedMcpInput {
    /// Server name (as stored in config).
    pub server_name: String,
    /// Agent ID.
    pub agent_id: String,
    /// Optional project path.
    pub project_path: Option<String>,
}

/// Remove an MCP server from an agent's configuration file.
#[tauri::command]
pub fn remove_deployed_mcp(input: RemoveDeployedMcpInput) -> Result<(), AppError> {
    let project = input.project_path.as_deref().map(std::path::Path::new);
    let deployer = ResourceDeployer::new();
    deployer.remove_mcp(&input.server_name, &input.agent_id, project)
}

/// Deploy a command (kind='command' prompt) to an agent's commands directory.
#[tauri::command]
pub async fn deploy_command_to_agent(
    input: DeployCommandInput,
    store: State<'_, Arc<LibraryStore>>,
) -> Result<(), AppError> {
    let store = store.inner().clone();
    let command = run_blocking_result(move || {
        let record = store
            .get_prompt_by_id(&input.command_id)
            .map_err(AppError::from)?
            .ok_or_else(|| {
                AppError::NotFound(format!("Command not found: {}", input.command_id))
            })?;
        if record.kind != "command" {
            return Err(AppError::InvalidInput(format!(
                "Prompt '{}' is not a command (kind={})",
                input.command_id, record.kind
            )));
        }
        Ok(record)
    })
    .await?;

    let project = input.project_path.as_deref().map(std::path::Path::new);
    let deployer = ResourceDeployer::new();
    deployer.deploy_command(&command, &input.agent_id, project)?;
    Ok(())
}

/// Input for deploying a command to an agent.
#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeployCommandInput {
    /// Prompt/command ID.
    pub command_id: String,
    /// Target agent ID.
    pub agent_id: String,
    /// Optional project path for project-level deployment.
    pub project_path: Option<String>,
}

/// List deployed command names for a given agent (reads from disk).
#[tauri::command]
pub fn list_deployed_commands(
    agent_id: String,
    project_path: Option<String>,
) -> Result<Vec<String>, AppError> {
    let project = project_path.as_deref().map(std::path::Path::new);
    let deployer = ResourceDeployer::new();
    deployer.list_deployed_commands(&agent_id, project)
}

/// Input for removing a deployed command.
#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoveDeployedCommandInput {
    /// Command name (file stem or directory name).
    pub command_name: String,
    /// Agent ID.
    pub agent_id: String,
    /// Optional project path.
    pub project_path: Option<String>,
}

/// Remove a deployed command from an agent's commands directory.
#[tauri::command]
pub fn remove_deployed_command(input: RemoveDeployedCommandInput) -> Result<(), AppError> {
    let project = input.project_path.as_deref().map(std::path::Path::new);
    let deployer = ResourceDeployer::new();
    deployer.remove_command(&input.command_name, &input.agent_id, project)
}
