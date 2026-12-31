//! 部署目标路径解析：MCP 配置路径、command 目录与通用资源路径。

use std::path::Path;

use super::super::plugin::AgentProvider;
use crate::common::agent::types::AgentConfig;
use crate::AppError;

/// 解析 MCP 配置文件路径（None = 不支持 MCP 部署）。
pub(super) fn mcp_path(
    config: &AgentConfig,
    project_path: Option<&Path>,
) -> Result<std::path::PathBuf, AppError> {
    AgentProvider::from(config)
        .resolve_mcp_path(project_path)
        .ok_or_else(|| {
            AppError::InvalidInput(format!("Agent '{}' does not support MCP", config.id))
        })
}

/// 由文件扩展名推断 MCP 配置格式（.toml → toml，其余 json）。
pub(super) fn mcp_format(path: &Path) -> &'static str {
    match path.extension().and_then(|e| e.to_str()) {
        Some("toml") => "toml",
        _ => "json",
    }
}

/// 解析 slash commands 目录（None = 不支持 command 部署）。
pub(super) fn command_dir(
    config: &AgentConfig,
    project_path: Option<&Path>,
) -> Result<std::path::PathBuf, AppError> {
    AgentProvider::from(config)
        .resolve_commands_dir(project_path)
        .ok_or_else(|| {
            AppError::InvalidInput(format!("Agent '{}' does not support commands", config.id))
        })
}
