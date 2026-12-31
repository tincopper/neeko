//! MCP 部署目标查询与应用命令。

use std::path::PathBuf;
use std::sync::Arc;
use tauri::State;

use crate::agent::resource_deployer::ResourceDeployer;
use crate::common::runtime::run_blocking_result;
use crate::library::mcp::commands::dto::McpServerTargetDto;
use crate::library::LibraryStore;
use crate::AppError;

/// Get deployment targets for an MCP server.
#[tauri::command]
pub async fn get_mcp_server_targets_cmd(
    server_id: String,
    store: State<'_, Arc<LibraryStore>>,
) -> Result<Vec<McpServerTargetDto>, AppError> {
    let store = store.inner().clone();
    run_blocking_result(move || {
        let targets = store
            .get_mcp_server_targets(&server_id)
            .map_err(AppError::from)?;
        Ok(targets
            .into_iter()
            .map(|t| McpServerTargetDto {
                id: t.id,
                server_id: t.server_id,
                agent_id: t.agent_id,
                target_path: t.target_path,
                status: t.status,
                deployed_at: t.deployed_at,
                last_error: t.last_error,
            })
            .collect())
    })
    .await
}

/// Apply project-bound MCP tag groups: deploy all servers in bound tag groups
/// to the project's local agents.
#[tauri::command]
pub async fn apply_project_mcp_servers_cmd(
    project_id: String,
    project_path: String,
    store: State<'_, Arc<LibraryStore>>,
) -> Result<(), AppError> {
    let store = store.inner().clone();
    let path = PathBuf::from(project_path);
    run_blocking_result(move || {
        let tg_ids = store
            .get_project_mcp_tag_groups(&project_id)
            .map_err(AppError::from)?;
        let deployer = ResourceDeployer::new();
        for tg_id in &tg_ids {
            let server_ids = store
                .get_servers_for_mcp_tag_group(tg_id)
                .map_err(AppError::from)?;
            for sid in &server_ids {
                if let Some(server) = store.get_mcp_server_by_id(sid).map_err(AppError::from)? {
                    let toggles = store
                        .get_mcp_tag_group_agent_toggles(tg_id, sid)
                        .map_err(AppError::from)?;
                    let enabled_agents: Vec<String> = if toggles.is_empty() {
                        deployer.agents_supporting("mcp")
                    } else {
                        toggles
                            .into_iter()
                            .filter(|(_, enabled)| *enabled)
                            .map(|(agent_id, _)| agent_id)
                            .collect()
                    };
                    for agent_id in &enabled_agents {
                        if let Err(e) = deployer.deploy_mcp(&server, agent_id, Some(&path)) {
                            log::error!(
                                "Failed to deploy MCP server '{}' to agent '{}': {e}",
                                server.name,
                                agent_id
                            );
                        }
                    }
                }
            }
        }
        Ok(())
    })
    .await
}
