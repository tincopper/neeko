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
        tauri::generate_handler![
            // ── project ──────────────────────────────────────────────────────
            $crate::project::commands::add_project,
            $crate::project::commands::add_connection_project,
            $crate::project::commands::set_remote_project_auth,
            $crate::project::commands::remove_project,
            $crate::project::commands::list_projects,
            $crate::project::commands::get_project,
            $crate::project::commands::refresh_git_info,
            $crate::project::commands::set_active_project,
            $crate::project::commands::get_active_project,
            $crate::project::commands::set_view_terminal,
            $crate::project::commands::set_view_diff,
            $crate::project::commands::set_project_collapsed,
            $crate::project::commands::set_project_color,
            $crate::project::commands::rename_project,
            $crate::project::commands::change_project_path,
            $crate::project::commands::reorder_projects,
            $crate::project::commands::set_project_primary_language,
            $crate::project::commands_clone::clone_git_project,
            $crate::project::commands_clone::cancel_project_clone,
            // project — IDE
            $crate::project::commands_ide::set_project_ide,
            $crate::project::commands_ide::open_ide,
            $crate::project::commands_ide::open_wsl_ide,
            $crate::project::commands_ide::open_remote_ide,
            // ── session ──────────────────────────────────────────────────────
            $crate::session::commands::greet,
            $crate::session::commands::save_session,
            $crate::session::commands::load_session,
            $crate::session::commands::get_config_dir,
            $crate::session::commands::save_config,
            $crate::session::commands::load_config,
            $crate::session::commands::save_vcs_settings_command,
            $crate::session::commands::load_vcs_settings_command,
            // ── app lifecycle ────────────────────────────────────────────────
            $crate::about::commands::get_app_info,
            $crate::app::commands::confirm_app_exit,
            // ── updater ──────────────────────────────────────────────────────
            $crate::updater::commands::updater_get_status,
            $crate::updater::commands::updater_check,
            $crate::updater::commands::updater_check_background,
            $crate::updater::commands::updater_changelog,
            $crate::updater::commands::updater_download,
            $crate::updater::commands::updater_install_and_restart,
            // ── terminal ─────────────────────────────────────────────────────
            $crate::terminal::commands::create_terminal_session,
            $crate::terminal::commands::close_terminal_session,
            $crate::terminal::commands::detach_terminal_session,
            $crate::terminal::commands::resize_terminal,
            $crate::terminal::commands::repaint_terminal_session,
            $crate::terminal::commands::terminal_drain,
            $crate::terminal::commands::terminal_drain_wait,
            $crate::terminal::commands::terminal_drain_wait_multi,
            $crate::terminal::commands::terminal_drain_multi_wake,
            // ── live sessions ────────────────────────────────────────────────
            $crate::live_sessions::commands::list_live_sessions,
            $crate::live_sessions::commands::wait_live_sessions,
            $crate::live_sessions::commands::report_live_session_activity,
            $crate::live_sessions::commands::rename_live_session,
            $crate::live_sessions::commands::sync_live_session_surfaces,
            $crate::live_sessions::commands::live_session_resume_command,
            $crate::live_sessions::commands::adopt_live_session,
            $crate::app::session_lifecycle::delete_live_session,
            $crate::app::session_lifecycle::delete_unit_sessions,
            $crate::app::unit_rename::move_unit,
            // ── agent ────────────────────────────────────────────────────────
            $crate::agent::commands::list_agents,
            $crate::agent::commands::get_agent,
            $crate::agent::commands::list_agent_models,
            $crate::agent::commands::list_agent_commands,
            $crate::agent::commands::add_agent,
            $crate::agent::commands::remove_agent,
            $crate::agent::commands::set_project_agents,
            $crate::agent::commands::check_agents_installed,
            $crate::agent::commands::import_agent_icon,
            $crate::agent::commands::discover_opencode_models,
            // ── Generic cache commands ───────────────────────────────────
            $crate::common::cache::commands::cache_get_many,
            $crate::common::cache::commands::cache_list_keys,
            $crate::common::cache::commands::cache_delete_many,
            $crate::common::cache::commands::cache_put_many,
            $crate::common::cache::commands::cache_evict,
            $crate::common::cache::commands::cache_clear,
            // ── MCP server commands ──────────────────────────────────────
            $crate::library::mcp::commands::list_mcp_servers,
            $crate::library::mcp::commands::get_mcp_server,
            $crate::library::mcp::commands::save_mcp_server,
            $crate::library::mcp::commands::update_mcp_server_cmd,
            $crate::library::mcp::commands::delete_mcp_server_cmd,
            $crate::library::mcp::commands::deploy_mcp_to_agent,
            $crate::library::mcp::commands::list_deployed_mcp,
            $crate::library::mcp::commands::remove_deployed_mcp,
            $crate::library::mcp::commands::test_mcp_server_cmd,
            $crate::library::mcp::commands::search_mcp_registry_cmd,
            $crate::library::mcp::commands::fetch_mcp_registry_server_cmd,
            // MCP tag groups
            $crate::library::mcp::commands::get_mcp_tag_groups,
            $crate::library::mcp::commands::create_mcp_tag_group,
            $crate::library::mcp::commands::delete_mcp_tag_group_cmd,
            $crate::library::mcp::commands::update_mcp_tag_group_cmd,
            $crate::library::mcp::commands::reorder_mcp_tag_groups_cmd,
            $crate::library::mcp::commands::add_server_to_mcp_tag_group_cmd,
            $crate::library::mcp::commands::remove_server_from_mcp_tag_group_cmd,
            $crate::library::mcp::commands::get_servers_for_mcp_tag_group_cmd,
            $crate::library::mcp::commands::set_mcp_server_agent_toggle_cmd,
            // MCP project bindings
            $crate::library::mcp::commands::get_project_mcp_tag_groups_cmd,
            $crate::library::mcp::commands::set_project_mcp_tag_groups_cmd,
            $crate::library::mcp::commands::add_project_mcp_tag_group_cmd,
            $crate::library::mcp::commands::remove_project_mcp_tag_group_cmd,
            $crate::library::mcp::commands::get_all_project_mcp_tag_group_counts_cmd,
            $crate::library::mcp::commands::apply_project_mcp_servers_cmd,
            // MCP targets
            $crate::library::mcp::commands::get_mcp_server_targets_cmd,
             $crate::library::mcp::commands::deploy_command_to_agent,
             $crate::library::mcp::commands::list_deployed_commands,
             $crate::library::mcp::commands::remove_deployed_command,
             $crate::library::mcp::commands::resolve_slash_resource,
             $crate::library::mcp::commands::get_agent_capabilities,
             $crate::library::mcp::commands::list_agents_supporting,
            // ── connection ───────────────────────────────────────────────────
            $crate::connection::commands::get_wsl_distros,
            $crate::connection::commands::get_wsl_directories,
            $crate::connection::commands::get_wsl_home_dir,
            $crate::connection::commands::test_remote_connection,
            $crate::connection::commands::list_remote_directories,
            // ── conversation ─────────────────────────────────────────────────
            $crate::conversation::commands::scan_conversations,
            $crate::conversation::commands::list_conversations,
            $crate::conversation::commands::get_conversation_messages,
            $crate::conversation::commands::get_conversation_stats,
            $crate::conversation::commands::search_conversation_messages,
            $crate::conversation::commands::search_conversations,
            $crate::conversation::commands::update_conversation,
            $crate::conversation::commands::delete_conversation,
            $crate::conversation::commands::get_resume_command,
            $crate::conversation::commands::copy_conversation_markdown,
            // ── agent chat ───────────────────────────────────────────────────
            $crate::agent::chat::commands::agent_stream,
            $crate::agent::chat::commands::agent_chat_open,
            $crate::agent::chat::commands::agent_chat_resume,
            $crate::agent::chat::commands::agent_chat_supports_resume,
            $crate::agent::chat::commands::agent_stream_cancel,
            $crate::agent::chat::commands::agent_approve,
            $crate::agent::chat::commands::agent_input,
            $crate::agent::chat::commands::agent_set_config_option,
            $crate::agent::chat::commands::agent_context_set,
            $crate::agent::chat::commands::agent_chat_context,
            // chat 可见会话上报（通知焦点抑制事实源）
            $crate::agent::chat::commands::agent_chat_set_visible,
            $crate::agent::chat::translation::translation_stream,
            // ── notification（应用级通知域薄命令）─────────────────────────────
            $crate::notification::commands::notification_settings_get,
            $crate::notification::commands::notification_settings_set,
            $crate::notification::commands::notification_test_send,
            $crate::notification::commands::notification_claim_reflow_ready,
            // ── integrations（外部 Provider 凭证与非敏感连接状态）─────────────
            $crate::integrations::commands::linear_status,
            $crate::integrations::commands::linear_connect,
            $crate::integrations::commands::linear_disconnect,
            $crate::integrations::commands::linear_list_work_items,
            // ── agent team（协调基质：以队长身份开会话 + 面板的两条读路径）────
            $crate::agent::team::commands::start_team_session,
            $crate::agent::team::commands::team_list,
            $crate::agent::team::commands::team_close,
            $crate::agent::team::commands::team_resume,
            $crate::agent::team::commands::team_delete,
            $crate::agent::team::commands::team_rename,
            $crate::agent::team::commands::team_snapshot,
            $crate::agent::team::commands::team_task_detail,
            $crate::agent::team::commands::team_task_events,
            $crate::agent::team::commands::team_task_retry,
            $crate::agent::team::commands::team_member_detail,
            $crate::agent::team::commands::team_launchable_agents,
            $crate::agent::team::commands::team_options,
            $crate::agent::team::commands::team_role_list,
            $crate::agent::team::commands::team_role_save,
            $crate::agent::team::commands::team_role_delete,
            // ── agent CLI hooks（源 B：摄入与安装态）──────────────────────────
            $crate::agent::hooks::commands::agent_hooks_apply,
            $crate::agent::hooks::commands::agent_hooks_status,
            // ── work items（统一任务中心：Local Provider CRUD + 执行记录）──────
            $crate::work_items::commands::work_item_stage_plan,
            $crate::work_items::commands::work_item_list,
            $crate::work_items::commands::work_item_create,
            $crate::work_items::commands::work_item_update,
            $crate::work_items::commands::work_item_transition,
            $crate::work_items::commands::work_item_delete,
            $crate::work_items::commands::work_item_run_list,
            $crate::work_items::commands::work_item_run_record,
            $crate::work_items::commands::work_item_run_refresh,
            // ── work item → team（组合根编排：建队 + 交上下文 + 记 team Run）─────
            $crate::app::work_item_dispatch::work_item_team_dispatch,
            $crate::app::work_item_dispatch::work_item_team_refresh,
            // ── search ────────────────────────────────────────────────────────
            $crate::search::commands::search_run,
            $crate::search::commands::search_stop,
            // ── git ──────────────────────────────────────────────────────────
            // staging
            $crate::git::commands::stage_files,
            $crate::git::commands::unstage_files,
            $crate::git::commands::stage_all,
            $crate::git::commands::unstage_all,
            $crate::git::commands::discard_files,
            // remote
            $crate::git::commands::fetch,
            $crate::git::commands::pull,
            $crate::git::commands::push,
            $crate::git::commands::cancel_git_sync,
            $crate::git::commands::fetch_with_credentials,
            $crate::git::commands::pull_with_credentials,
            $crate::git::commands::push_with_credentials,
            $crate::git::commands::push_branch,
            $crate::git::commands::push_branch_with_credentials,
            $crate::git::commands::commit_files,
            // cherry-pick / revert / tag / history rewrite
            $crate::git::commands::cherry_pick,
            $crate::git::commands::revert,
            $crate::git::commands::create_tag,
            $crate::git::commands::reset_to_commit,
            $crate::git::commands::undo_commit,
            $crate::git::commands::get_head_hash,
            // branching
            $crate::git::commands::checkout_branch,
            $crate::git::commands::create_branch,
            $crate::git::commands::delete_branch,
            $crate::git::commands::rename_branch,
            $crate::git::commands::create_and_switch_branch,
            $crate::git::commands::checkout_detached,
            $crate::git::commands::merge_branch,
            $crate::git::commands::rebase_branch,
            // worktree
            $crate::git::commands::create_worktree,
            $crate::git::commands::remove_worktree,
            $crate::git::commands::rename_worktree,
            $crate::git::commands::is_worktree_dirty,
            // info / read
            $crate::git::commands::get_git_info,
            $crate::git::commands::get_git_branch_info,
            $crate::git::commands::get_workspace_status,
            $crate::git::commands::set_visible_workspaces,
            $crate::git::commands::get_untracked_files,
            $crate::git::commands::get_changed_files_diff_stats,
            $crate::git::commands::get_file_diff,
            $crate::git::commands::get_conflict_stages,
            $crate::git::commands::resolve_conflict,
            $crate::git::commands::is_git_repo,
            $crate::git::commands::canonical_worktree_path,
            // commit log / history
            $crate::git::commands::get_commit_log,
            $crate::git::commands::query_commit_log,
            $crate::git::commands::get_git_ref_tree,
            $crate::git::commands::get_git_log_filter_options,
            $crate::git::commands::get_commit_branches,
            $crate::git::commands::get_commit_detail,
            $crate::git::commands::get_commit_files,
            $crate::git::commands::get_commit_file_diff,
            $crate::git::commands::get_file_blame,
            $crate::git::commands::get_ahead_behind,
            $crate::git::commands::get_stash_list,
            $crate::git::commands::get_stash_files,
            $crate::git::commands::get_stash_file_diff,
            $crate::git::commands::stash_apply,
            $crate::git::commands::stash_pop,
            // default branch
            $crate::git::commands::default_branch,
            // unified commit message
            $crate::agent::commands_commit::generate_commit_message,
            // remote utilities
            $crate::connection::commands::get_remote_home_dir,
            // PR commands
            $crate::git::commands::is_gh_installed_command,
            $crate::git::commands::is_gh_authenticated_command,
            $crate::git::commands::is_glab_installed_command,
            $crate::git::commands::is_glab_authenticated_command,
            $crate::git::commands::list_prs_command,
            $crate::git::commands::list_repo_labels_command,
            $crate::git::commands::list_repo_authors_command,
            $crate::git::commands::view_pr_command,
            $crate::git::commands::create_pr_command,
            $crate::git::commands::merge_pr_command,
            $crate::git::commands::close_pr_command,
            $crate::git::commands::list_pr_files_command,
            $crate::git::commands::list_pr_commits_command,
            // PR comment commands
            $crate::git::commands::list_pr_comments_command,
            $crate::git::commands::add_pr_comment_command,
            $crate::git::commands::edit_pr_comment_command,
            $crate::git::commands::delete_pr_comment_command,
            $crate::git::commands::add_comment_reaction_command,
            // PR review comment commands
            $crate::git::commands::add_pr_review_comment_command,
            $crate::git::commands::list_pr_review_comments_command,
            // ── file ──────────────────────────────────────────────────────────
            $crate::file::commands::reveal_in_file_manager,
            $crate::file::commands::file_exists,
            $crate::file::commands::read_dir_tree,
            $crate::file::commands::read_file_content,
            $crate::file::commands::read_file_bytes,
            $crate::file::commands::read_file_size,
            $crate::file::commands::read_file_stat,
            $crate::file::commands::read_external_file_content,
            $crate::file::commands::probe_external_file,
            $crate::file::commands::write_file_content,
            $crate::file::commands::create_new_file,
            $crate::file::commands::save_new_file,
            $crate::file::commands::create_directory,
            $crate::file::commands::delete_path,
            $crate::file::commands::rename_path,
            // ── task ─────────────────────────────────────────────────────────
            $crate::task::commands::get_task_configs,
            $crate::task::commands::discover_task_configs,
            $crate::task::commands::import_discovered_task,
            $crate::task::commands::save_task_config,
            $crate::task::commands::delete_task_config,
            $crate::task::commands::stop_task,
            // ── browser ──────────────────────────────────────────────────────
            $crate::browser::commands::create_browser_webview,
            $crate::browser::commands::browser_navigate,
            $crate::browser::commands::browser_set_bounds,
            $crate::browser::commands::browser_open_devtools,
            $crate::browser::commands::browser_reset_zoom,
            $crate::browser::commands::browser_close,
            $crate::browser::commands::browser_set_visible,
            $crate::browser::commands::browser_go_back,
            $crate::browser::commands::browser_go_forward,
            $crate::browser::commands::open_in_default_browser,
            $crate::browser::commands::browser_start_picker,
            $crate::browser::commands::browser_stop_picker,
            $crate::library::skill::commands::get_managed_skills,
            $crate::library::skill::commands::get_skill_document,
            $crate::library::skill::commands::get_skill_document_at_path,
            $crate::library::skill::commands::save_skill_document,
            $crate::library::skill::commands::refresh_skill_metadata,
            $crate::library::skill::commands::clear_all_managed_skills,
            $crate::library::skill::commands::delete_managed_skill,
            $crate::library::skill::commands::get_tag_groups,
            $crate::library::skill::commands::create_tag_group,
            $crate::library::skill::commands::delete_tag_group_cmd,
            $crate::library::skill::commands::install_local_skill,
            $crate::library::skill::commands::scan_local_skills,
            $crate::library::skill::commands::import_discovered_skill,
            $crate::library::skill::commands::preview_git_install,
            $crate::library::skill::commands::confirm_git_install,
            $crate::library::skill::commands::cancel_git_preview,
            $crate::library::skill::commands::check_skill_update,
            $crate::library::skill::commands::update_skill,
            $crate::library::skill::commands::update_tag_group_cmd,
            $crate::library::skill::commands::reorder_tag_groups_cmd,
            $crate::library::skill::commands::add_skill_to_tag_group_cmd,
            $crate::library::skill::commands::remove_skill_from_tag_group_cmd,
            $crate::library::skill::commands::get_skills_for_tag_group_cmd,
            $crate::library::skill::commands::get_all_tags_cmd,
            $crate::library::skill::commands::set_skill_tags_cmd,
            $crate::library::skill::commands::set_managed_skill_enabled_cmd,
            $crate::library::skill::commands::set_skill_tool_toggle_cmd,
            $crate::library::skill::commands::sync_tag_group_cmd,
            $crate::library::skill::commands::unsync_tag_group_cmd,
            $crate::library::skill::commands::apply_project_skills_cmd,
            $crate::library::skill::commands::get_project_tag_groups_cmd,
            $crate::library::skill::commands::set_project_tag_groups_cmd,
            $crate::library::skill::commands::add_project_tag_group_cmd,
            $crate::library::skill::commands::remove_project_tag_group_cmd,
            $crate::library::skill::commands::create_skill,
            $crate::library::skill::commands::fetch_leaderboard,
            $crate::library::skill::commands::search_skillssh,
            $crate::library::skill::commands::install_from_skillssh,
            $crate::library::skill::commands::get_agent_skills_cmd,
            $crate::library::skill::commands::import_skill_to_agent_cmd,
            $crate::library::skill::commands::remove_skill_from_agent_cmd,
            $crate::library::skill::commands::get_project_skills_cmd,
            $crate::library::skill::commands::import_skills_to_project_cmd,
            $crate::library::skill::commands::remove_skill_from_project_cmd,
            $crate::library::skill::commands::set_project_skill_agent_enabled_cmd,
            $crate::library::skill::commands::set_project_skill_enabled_cmd,
            $crate::library::skill::commands::get_all_project_skill_counts,
            $crate::library::skill::commands::get_all_project_tag_group_counts,
            $crate::library::skill::commands::list_prompts,
            $crate::library::skill::commands::get_prompt,
            $crate::library::skill::commands::save_prompt,
            $crate::library::skill::commands::update_prompt_cmd,
            $crate::library::skill::commands::delete_prompt_cmd,
            $crate::library::skill::commands::use_prompt_cmd,
            $crate::library::skill::commands::resolve_slash_prompt,
            $crate::library::skill::commands::get_all_prompt_tags_cmd,
            // ── action (resource library) ─────────────────────────────────
            // ── library bundle (import/export) ─────────────────────────────
            // ── theme ────────────────────────────────────────────────────────
            $crate::theme::commands::sync_agent_theme,
            $crate::theme::commands::list_custom_themes,
            $crate::theme::commands::get_custom_theme,
            // ── settings ─────────────────────────────────────────────────────
            $crate::lsp::commands::lsp_request,
            $crate::lsp::commands::lsp_notification,
            $crate::lsp::commands::lsp_close_session,
            $crate::lsp::commands::lsp_list_sessions,
            $crate::lsp::commands::lsp_restart_session,
            $crate::lsp::commands::lsp_stop_session,
            $crate::lsp::commands::lsp_get_server_info,
            $crate::lsp::commands::lsp_read_preauthorized_file,
            $crate::lsp::commands::lsp_read_class_file_contents,
            $crate::lsp::commands::lsp_get_server_logs,
            $crate::lsp::commands::lsp_restart_all_sessions,
            $crate::lsp::commands::java_debug_ensure_bundle,
            $crate::lsp::commands::lsp_stop_all_sessions,
            $crate::lsp::commands::lsp_go_to_definition,
            $crate::lsp::commands::lsp_go_to_implementation,
            $crate::lsp::commands::lsp_server_capabilities,
            $crate::lsp::commands::lsp_transport,
            $crate::lsp::commands::lsp_detect_project_profile,
            $crate::lsp::commands::lsp_check_server_installed,
            $crate::lsp::commands::lsp_claim_document,
            $crate::lsp::commands::lsp_release_document,
            $crate::lsp::commands::lsp_get_extension_map,
            $crate::lsp::commands::lsp_get_extension_conflicts,
            $crate::lsp::commands::lsp_apply_settings,
            $crate::lsp::commands::lsp_push_settings_change,
            $crate::lsp::commands::lsp_resolve_language,
            $crate::lsp::commands::lsp_external_roots,
            $crate::lsp::commands::lsp_list_external_root_files,
            $crate::lsp::commands::lsp_read_external_archive_entry,
            $crate::lsp::commands::lsp_download_archive_sources,
            $crate::lsp::commands::lsp_find_references,
            // ── dap ──────────────────────────────────────────────────────────
            $crate::dap::commands::dap_list_configs,
            $crate::dap::commands::dap_save_configs,
            $crate::dap::commands::dap_discover_entries,
            $crate::dap::commands::dap_start_session,
            $crate::dap::commands::dap_start_session_config,
            $crate::dap::commands::dap_stop_session,
            $crate::dap::commands::dap_list_sessions,
            $crate::dap::commands::dap_set_breakpoints,
            $crate::dap::commands::dap_get_breakpoints,
            $crate::dap::commands::dap_set_breakpoints_muted,
            $crate::dap::commands::dap_get_breakpoints_muted,
            $crate::dap::commands::dap_control,
            $crate::dap::commands::dap_stack_trace,
            $crate::dap::commands::dap_source_content,
            $crate::dap::commands::dap_read_external_source,
            $crate::dap::commands::dap_variables,
            $crate::dap::commands::dap_variables_by_reference,
            $crate::dap::commands::dap_evaluate,
            $crate::dap::commands::dap_check_adapter,
            $crate::dap::commands::debug_build_test_binary,
            $crate::dap::commands::debug_java_start,
            $crate::dap::commands::debug_start,
            $crate::dap::commands::debug_retry,
            $crate::dap::commands::debug_cancel,
            $crate::dap::commands::debug_list_attempts,
            // ── common (cross-domain) ────────────────────────────────────────
            $crate::common::commands::log_frontend_error,
            $crate::settings::commands::get_system_fonts,
            $crate::settings::commands::reset_font_cache,
        ]
    };
}
