//! Neeko — Multi-project AI Agent session manager for Tauri 2.

#![deny(
    clippy::dbg_macro,
    clippy::todo,
    clippy::print_stdout,
    clippy::wildcard_imports,
    unused_must_use
)]
// 测试码豁免口径：`AppError`/锁中毒等断言天然需要 expect/unwrap，而 `[lints.clippy]` 的
// `deny` 面向**生产码**（见 Cargo.toml 注释）。在 crate 根显式降级为 warn，让
// `cargo clippy --all-targets -D warnings`（更强口径）不再被全仓测试码顶红；
// 生产码仍是 deny（cfg(test) 为假时本属性不生效）。
#![cfg_attr(test, allow(clippy::expect_used, clippy::unwrap_used))]
// Notes on lints omitted from this deny block:
// - missing_docs: set to "warn" in Cargo.toml [lints.rust] instead; too many
//   undocumented public items for a blanket deny — needs a dedicated doc sprint.
// - rust_2018_idioms: set to "warn" in Cargo.toml (default for edition 2021);
//   the elided_lifetimes_in_paths sub-lint fires ~46 times across the codebase,
//   requiring a separate cleanup pass before promoting to deny.

/// Application about information (version & metadata).
pub mod about;
/// Agent lifecycle management, commands, configuration, and plugin system.
///
/// Agent Chat (multi-agent conversation surface) lives in the `chat` submodule.
pub mod agent;
mod app;
mod app_menu;
mod app_state;
/// Browser webview management for UI-embedded browsing.
pub mod browser;
/// Shared types, utilities, and helpers.
pub mod common;
/// Remote connection management (SSH, WSL).
pub mod connection;
/// Conversation scanning, search, and export.
pub mod conversation;
/// Core runtime, executor, and process utilities.
pub mod core;
/// Debug Adapter Protocol client management.
pub mod dap;
/// File system operations.
pub mod file;
/// Git integration (status, diff, branch, commit, PR).
pub mod git;
/// External provider integrations (credential storage + connection state).
pub mod integrations;
/// Skill management (install, configure, tag, sync).
/// Library management (skills, MCP, prompts, actions).
pub mod library;
/// Live session registry — the single source of truth for session state and titles.
pub mod live_sessions;
/// Language Server Protocol client management.
pub mod lsp;
/// Application-level notification domain (business-agnostic policy + dispatch).
/// 业务域单向依赖其门面，本域禁止 import 任何业务域（design.md T4/D6）。
pub mod notification;
/// Platform difference centralization (Platform Adapter).
pub mod platform;
/// Project management (add, remove, list, config).
pub mod project;
/// Search domain (content full-text search across local / WSL / SSH).
pub mod search;
/// 进程内 HTTP 服务端（C/S 架构的 L1 网关引擎）。
///
/// 基础设施层：引擎与门**不 import 任何业务域、不 import tauri**
/// （护栏 `check_server_no_business_dep`），业务路由组由组合根组装注入。
pub mod server;
/// Session persistence (save / load workspace state).
pub mod session;
/// Application settings management.
pub mod settings;
/// Task configuration and execution.
pub mod task;
/// Terminal emulation (local, WSL, remote).
pub mod terminal;
/// Theme synchronization for agents and terminals.
pub mod theme;
/// 应用内版本更新（检查 / 下载验签 / 安装重启）。
pub mod updater;
/// 统一任务中心（Local Provider 工作项 + 执行记录）。
pub mod work_items;

pub use app::run;
pub use app_state::AppStateWrapper;
pub use common::error::AppError;

/// 聚合所有 Tauri 命令到 invoke_handler
#[macro_export]
macro_rules! neeko_invoke_handler {
    () => {
        include!(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/src/neeko_invoke_handler.rs"
        ))
    };
}
