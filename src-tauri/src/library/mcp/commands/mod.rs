//! Tauri commands for MCP server CRUD, tag groups, deployment targets, and registry.
//!
//! 按命令族拆成同级模块（红线 9：本文件只做 `mod` 声明与 `pub use`）：
//! 共享 DTO / 输入类型在 [`dto`]，server CRUD 在 [`server`]，tag group 在 [`tag_group`]，
//! 项目绑定在 [`project`]，部署目标在 [`targets`]，连接探测在 [`connection_test`]，
//! 市场在 [`registry`]，部署在 [`deploy`]，slash 解析与 agent 能力在 [`slash`]。
//!
//! `pub use *` 把子模块命令（含宏生成的 `__cmd__*`）拍平到本模块，路径
//! `crate::library::mcp::commands::<name>` 因此仍解析到同一份实现。

mod connection_test;
mod deploy;
mod dto;
mod project;
mod registry;
mod server;
mod slash;
mod tag_group;
mod targets;

#[cfg(test)]
mod tests;

pub use connection_test::*;
pub use deploy::*;
pub use dto::*;
pub use project::*;
pub use registry::*;
pub use server::*;
pub use slash::*;
pub use tag_group::*;
pub use targets::*;
