//! Unified library store combining skill, MCP, and prompt management.
//!
//! Replaces the old `SkillStore` + `McpStore` duo. All methods from both
//! stores are available on this single facade, backed by the shared
//! `neeko.db` connection pool.
//!
//! 按「谁拥有那份数据」拆成同级模块（红线 9：本文件只做 `mod` 声明与 `pub use`）：
//! 门面 / 类型 / 连接池在 [`core`]，技能与部署目标、技能标签在 [`skills`]，
//! 标签组与项目绑定在 [`tag_groups`]，Prompt 在 [`prompts`]，MCP 服务器与部署目标在
//! [`mcp`]，MCP 标签组与项目绑定在 [`mcp_tag_groups`]，设置与缓存在 [`settings`]。

mod core;
mod mcp;
mod mcp_tag_groups;
mod prompts;
mod settings;
mod skills;
mod tag_groups;

#[cfg(test)]
mod tests;

pub use core::LibraryStore;

// Re-export types from sub-modules for convenience
pub use crate::library::mcp::types::{McpServerTargetRecord, McpTagGroupRecord};
pub use crate::library::skill::types::McpServerRecord;
pub use crate::library::skill::types::{
    PromptRecord, PromptVariableRecord, SkillRecord, SkillTargetRecord, TagGroupRecord,
};
