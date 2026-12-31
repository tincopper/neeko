//! Slash 资源解析与 agent 能力查询命令。

use serde::Serialize;
use std::sync::Arc;
use tauri::State;

use crate::agent::resource_deployer::ResourceDeployer;
use crate::common::runtime::run_blocking_result;
use crate::library::LibraryStore;
use crate::AppError;

/// Resource resolved from a slash command — either a prompt or a command.
#[derive(Debug, Serialize)]
pub struct SlashResourceDto {
    /// Resource kind: "prompt" or "command".
    pub kind: String,
    /// Resource ID.
    pub id: String,
    /// Display name.
    pub name: String,
    /// Resolved content (with variables intact).
    pub content: String,
    /// Slash trigger.
    pub slash: Option<String>,
}

/// Resolve a slash command to a prompt or command (project scope overrides global).
#[tauri::command]
pub async fn resolve_slash_resource(
    slash: String,
    project_id: Option<String>,
    store: State<'_, Arc<LibraryStore>>,
) -> Result<Option<SlashResourceDto>, AppError> {
    let store = store.inner().clone();
    run_blocking_result(move || {
        for kind in ["command", "prompt"] {
            let target_kind = kind.to_string();
            let found = {
                let store_ref = &store;
                let store_ref2 = &store;
                let project_match: Option<crate::library::skill::types::PromptRecord> = store_ref
                    .get_all_prompts()
                    .map_err(AppError::from)?
                    .into_iter()
                    .find(|p| {
                        p.kind == target_kind
                            && p.slash.as_deref() == Some(slash.as_str())
                            && p.scope == "project"
                            && p.project_id.as_deref() == project_id.as_deref()
                    });
                if project_match.is_some() {
                    project_match
                } else {
                    store_ref2
                        .get_all_prompts()
                        .map_err(AppError::from)?
                        .into_iter()
                        .find(|p| {
                            p.kind == target_kind
                                && p.slash.as_deref() == Some(slash.as_str())
                                && p.scope == "global"
                        })
                }
            };
            if let Some(p) = found {
                return Ok(Some(SlashResourceDto {
                    kind: p.kind,
                    id: p.id,
                    name: p.name,
                    content: p.content,
                    slash: p.slash,
                }));
            }
        }
        Ok(None)
    })
    .await
}

/// Get agent capabilities (what resource types each agent supports).
#[tauri::command]
pub fn get_agent_capabilities(
    agent_id: String,
) -> Result<Option<crate::agent::resource_deployer::AgentCapabilitiesDto>, AppError> {
    let deployer = ResourceDeployer::new();
    Ok(deployer.agent_capabilities(&agent_id))
}

/// List agent IDs that support a given capability.
#[tauri::command]
#[must_use]
pub fn list_agents_supporting(capability: String) -> Vec<String> {
    let deployer = ResourceDeployer::new();
    deployer.agents_supporting(&capability)
}
