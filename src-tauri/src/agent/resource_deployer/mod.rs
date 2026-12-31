//! Unified resource deployer for MCP servers and Commands.
//!
//! Resolves target paths through `AgentConfig.deploy`（DeploySpec 模板）and writes
//! resources in the format each agent expects (JSON, TOML, or markdown).
//!
//! Core principle: **no hardcoded paths** — everything goes through DeploySpec.
//!
//! 按「谁拥有这份数据」拆成同级模块（红线 9：本文件只做 `mod` 声明与 `pub use`）：
//! 类型在 [`types`]，目标路径解析在 [`paths`]，MCP 部署在 [`mcp`]，
//! command 部署在 [`commands`]，共享状态与能力查询在 [`core`]。

mod commands;
mod core;
mod mcp;
mod paths;
mod types;

#[cfg(test)]
mod tests;

pub use core::ResourceDeployer;
pub use types::{AgentCapabilitiesDto, ResourceDeployResult, ResourceKind};
