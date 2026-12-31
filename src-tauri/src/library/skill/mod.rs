//! Skill management: installation, scanning, syncing, repository, and marketplace integration.

/// Central repository directory management.
pub mod central_repo;
/// Skill management commands exposed to the Tauri frontend.
pub mod commands;
/// Content-addressed hashing for skill directories.
pub mod content_hash;
/// API contract types returned to the frontend.
pub mod dto;
/// Git repository cloning and URL parsing helpers.
pub mod git_fetcher;
/// Skill installation from local paths, archives, and git.
pub mod installer;
/// Skill deployment path derivation.
pub mod paths;
/// Scanning tool directories for unmanaged skills.
pub mod scanner;
/// Business orchestration: scanning, syncing, deployment.
pub mod service;
/// SKILL.md frontmatter parsing utilities.
pub mod skill_metadata;
/// skills.sh marketplace HTTP client.
pub mod skillssh_api;
/// Sync engine for deploying skills to tool directories.
pub mod sync_engine;
/// Shared types and DTOs.
pub mod types;
