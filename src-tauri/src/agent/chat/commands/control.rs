//! Agent Chat 会话控制命令：审批 / 补充输入 / 配置项 / 上下文 / 取消 / 可见性。

use super::context::{resolve_agent_config, resolve_workspace_ctx};
use crate::agent::chat::adapter::adapter_for;
use crate::agent::chat::events::{ContextManifest, SessionRequest};
use crate::AppError;
use crate::AppStateWrapper;
use tauri::State;

/// Report the chat session currently visible to the user (R2.1 focus-suppression
/// fact source; `None` = user is not looking at a chat session).
#[tauri::command]
pub fn agent_chat_set_visible(
    session_id: Option<String>,
    state: State<'_, AppStateWrapper>,
) -> Result<(), AppError> {
    state.agent_chat_manager.set_visible_session(session_id);
    Ok(())
}

/// Approve / deny a pending tool call (Gate return, A2).
#[tauri::command]
pub async fn agent_approve(
    session_id: String,
    call_id: String,
    allow: bool,
    state: State<'_, AppStateWrapper>,
) -> Result<(), AppError> {
    state
        .agent_chat_manager
        .send(&session_id, SessionRequest::Approve { call_id, allow })
        .await
}

/// Send clarification input to the agent mid-turn (A2).
#[tauri::command]
pub async fn agent_input(
    session_id: String,
    turn_id: String,
    prompt: String,
    state: State<'_, AppStateWrapper>,
) -> Result<(), AppError> {
    state
        .agent_chat_manager
        .send(&session_id, SessionRequest::Input { turn_id, prompt })
        .await
}

/// Set one session config option (`session/set_config_option`).
///
/// 供模型 popover 里的 `model_config` / `thought_level` 控件使用。响应里的
/// 全量配置通过 `config_option_update` 事件回到前端 —— 本命令不返回状态，
/// 因为「改完之后是什么」由 agent 决定，不由客户端猜。
#[tauri::command]
pub async fn agent_set_config_option(
    session_id: String,
    config_id: String,
    value: serde_json::Value,
    state: State<'_, AppStateWrapper>,
) -> Result<(), AppError> {
    let value =
        serde_json::from_value::<crate::agent::chat::adapter::acp_config::SessionConfigValue>(
            value,
        )
        .map_err(|e| AppError::InvalidInput(format!("invalid config option value: {e}")))?;

    state
        .agent_chat_manager
        .send(
            &session_id,
            SessionRequest::SetConfigOption { config_id, value },
        )
        .await
}

/// Rebind context on project switch (A4).
#[tauri::command]
pub async fn agent_context_set(
    session_id: String,
    manifest: ContextManifest,
    state: State<'_, AppStateWrapper>,
) -> Result<(), AppError> {
    state
        .agent_chat_manager
        .send(&session_id, SessionRequest::ContextSet { manifest })
        .await
}

/// Cancel an in-flight stream.
#[tauri::command]
pub async fn agent_stream_cancel(
    session_id: String,
    state: State<'_, AppStateWrapper>,
) -> Result<(), AppError> {
    state
        .agent_chat_manager
        .send(&session_id, SessionRequest::Cancel)
        .await?;
    state.agent_chat_manager.unregister(&session_id);
    Ok(())
}

/// Return a context snapshot for a project (A4).
///
/// 项目级调用：地址**显式**取主 checkout（`WorkspaceSession::main`），cwd 仍走唯一解析入口 ——
/// 这里若按 `project.path` 拼，就会成为下一个「按 project 取根」的先例。
#[tauri::command]
pub async fn agent_chat_context(
    project_id: String,
    state: State<'_, AppStateWrapper>,
) -> Result<ContextManifest, AppError> {
    let workspace = crate::common::git::WorkspaceSession::main(project_id);
    let (project_name, env, cwd) = resolve_workspace_ctx(&state, &workspace).await?;
    Ok(ContextManifest {
        cwd,
        project_name,
        env,
        skills: Vec::new(),
        files: Vec::new(),
        mode: "auto".into(),
        workspace_key: workspace.key(),
    })
}

/// Whether the agent's adapter supports resuming native sessions as a live
/// Agent Chat. Drives the Histor panel entry visibility per conversation row.
// Tauri command（IPC 边界），返回值经 serde 序列化而非直接消费 —— 不适用 must_use。
#[allow(clippy::must_use_candidate)]
#[tauri::command]
pub fn agent_chat_supports_resume(agent_id: String, state: State<'_, AppStateWrapper>) -> bool {
    resolve_agent_config(&state, &agent_id)
        .ok()
        .and_then(|c| adapter_for(&c).ok())
        .map(|a| a.supports_chat_resume())
        .unwrap_or(false)
}
