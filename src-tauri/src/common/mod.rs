//! Common types, utilities, and shared modules used across the Neeko application.
//!
//! This crate provides error types, file-system utilities, git operations,
//! terminal management, command execution abstractions, and agent configuration
//! types that are consumed by both backend and frontend-facing code.

pub mod agent;
pub mod cache;
pub mod commands;
pub mod connection;
pub mod db;
/// Application error types and conversions.
pub mod error;
pub mod executor;
pub mod file;
pub mod git;
pub mod identity_env;
pub mod logger;
/// 应用数据目录与版本化库目录（`NEEKO_DB_DIR` 隔离旋钮）。
pub mod paths;
pub mod runtime;
/// 退出前的后台清理机制（组合根只声明任务表）。
pub mod shutdown;
pub mod terminal;
#[cfg(test)]
pub mod testing;
pub mod text;
pub mod theme_types;
pub mod types;
pub mod utils;

/// Re-exported runtime helpers for blocking async execution.
pub use runtime::{run_blocking, run_blocking_result, AppRuntime};
