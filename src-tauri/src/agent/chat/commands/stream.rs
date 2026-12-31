//! Agent Chat 会话启动 / 续写的三个入口：新建、恢复、静默建连。
//!
//! 三者共用 [`super::context::resolve_session_context`] 的前置解析与
//! [`super::pipeline::spawn_session_pipeline`] 的启动尾段。

use super::context::{build_resume_cursor, resolve_session_context};
use super::request::StreamRequest;
use super::spawn_session_pipeline;
use crate::agent::chat::adapter::adapter_for;
use crate::agent::chat::events::{SessionRequest, AGENT_CHAT_EVENT};
use crate::live_sessions::wiring::chat::{
    engage_existing as engage_live_session, ChatRegistrationKind,
};
use crate::AppError;
use crate::AppStateWrapper;
use tauri::State;

/// 续写目标的可用性判据（纯函数）。
///
/// `agent_stream` 收到显式 `sessionId` 时只允许投递给**仍被本 agent + 本 workspace
/// 拥有**的 live 会话；不可用时返回 `Conflict`，由前端把队列项/发送标为失败，
/// 而不是接受一个静默新建的会话。
pub(super) fn ensure_continuable(
    owned: bool,
    session_id: &str,
    agent_id: &str,
) -> Result<(), AppError> {
    if owned {
        return Ok(());
    }
    Err(AppError::Conflict(format!(
        "agent chat session '{session_id}' is no longer live for agent '{agent_id}'; \
         start a new session instead of continuing it"
    )))
}

/// Start a streamed session. Events arrive on the `agent-chat://event` channel.
///
/// If `req.session_id` is set, the prompt is sent as a new turn to that existing
/// session instead of creating a fresh one — this powers multi-turn dialogue.
#[tauri::command]
pub async fn agent_stream(
    req: StreamRequest,
    state: State<'_, AppStateWrapper>,
    app_handle: tauri::AppHandle,
) -> Result<String, AppError> {
    log::info!(
        "[agent_stream] Starting: agent_id={}, project_id={}, session_id={:?}",
        req.agent_id,
        req.project_id(),
        req.session_id
    );
    // Continue an existing session: route the new prompt to it directly — but
    // **only** when the session belongs to the requested agent + workspace.
    //
    // 不可复用时必须报错，**不得**静默新建会话：显式带 `sessionId` 的请求语义是
    // 「把这条 turn 投给这条会话」（队列消费 / 恢复后续写都依赖它）。静默换成
    // 新会话会让用户以为还在原上下文里继续，而实际已经换了 native session。
    // 首轮请求没有 `sessionId`，走下面的创建分支。
    if let Some(sid) = &req.session_id {
        ensure_continuable(
            state
                .agent_chat_manager
                .owns(sid, &req.agent_id, &req.workspace),
            sid,
            &req.agent_id,
        )?;
        log::info!("[agent_stream] Continuing existing session: {}", sid);
        let prompt = req.prompt.clone();
        state
            .agent_chat_manager
            .send(
                sid,
                SessionRequest::Turn {
                    prompt,
                    model_id: req.model_id,
                },
            )
            .await?;
        // 发送成功才翻转可见性：失败时侧栏不应出现一条「发送失败但已可见」的会话。
        // `agent_chat_open` 的 Silent 会话正是在这里第一次获得标题与 has_user_input。
        engage_live_session(&state.live_sessions, &app_handle, sid, &req.prompt);
        return Ok(sid.clone());
    }

    // Resolve agent config（数据对象：command + chat_transport 等）。
    let (agent, session_id, context) = resolve_session_context(&state, &req, false).await?;
    log::info!(
        "[agent_stream] Agent: command={}, chat={:?}",
        agent.command,
        agent.chat
    );

    // Create adapter + session via the factory (IO shape chosen inside the
    // adapter: Spawn / Connect / SSE / ACP — not bound to stdout/JSON-Lines).
    let adapter = adapter_for(&agent)?;
    let session = adapter.create(&context).await?;
    let cursor = build_resume_cursor(&req, &session_id, &context.cwd);
    spawn_session_pipeline(
        &state,
        &app_handle,
        &req,
        session_id.clone(),
        session,
        AGENT_CHAT_EVENT,
        Some(cursor),
        &context.cwd,
        // 用户发出了第一条消息：标题与可见性此刻就有（发送即出现在侧栏）。
        ChatRegistrationKind::Turn,
    );

    Ok(session_id)
}

/// Resume an existing native agent session (from the agent's own persisted
/// storage, discovered via the conversation scan) as a live Agent Chat.
///
/// The chat starts silent (no auto-prompt); history rendering is done by the
/// frontend from `get_conversation_messages`, and subsequent user turns flow
/// through the regular `agent_stream` continuation path.
#[tauri::command]
pub async fn agent_chat_resume(
    req: StreamRequest,
    native_session_id: String,
    state: State<'_, AppStateWrapper>,
    app_handle: tauri::AppHandle,
) -> Result<String, AppError> {
    if native_session_id.is_empty() {
        return Err(AppError::InvalidInput(
            "native_session_id is required for resume".into(),
        ));
    }
    log::info!(
        "[agent_chat_resume] Resuming native session {} for agent {}, project {}",
        native_session_id,
        req.agent_id,
        req.project_id()
    );

    // Resolve agent config（数据对象）与静默上下文（不发首轮 prompt）。
    let (agent, session_id, context) = resolve_session_context(&state, &req, true).await?;
    log::info!(
        "[agent_chat_resume] Agent: command={}, chat={:?}",
        agent.command,
        agent.chat
    );

    let adapter = adapter_for(&agent)?;
    if !adapter.supports_chat_resume() {
        return Err(AppError::Agent(format!(
            "agent {} does not support resuming into Agent Chat",
            req.agent_id
        )));
    }
    let session = adapter.resume(&context, &native_session_id).await?;
    let cursor = build_resume_cursor(&req, &session_id, &context.cwd);
    spawn_session_pipeline(
        &state,
        &app_handle,
        &req,
        session_id.clone(),
        session,
        AGENT_CHAT_EVENT,
        Some(cursor),
        &context.cwd,
        // 恢复的是用户已有的对话（带历史）：它本来就存在，直接可见。
        ChatRegistrationKind::Resume,
    );

    Ok(session_id)
}

/// 打开一个**静默会话**：建会话、拿 `configOptions`，但不发任何 prompt。
///
/// # 为什么需要它
///
/// 模型 / 推理档位 / 模式都只存在于会话的 `configOptions` 里（ACP 没有独立的
/// 「列档位」方法；Pi 虽然能会话外查，但模式与当前值仍要会话）。若等到用户
/// 发第一条消息才建会话，这几项选择器会在「选 agent → 发消息」之间缺席，
/// 用户看到的是一个残缺的工具条，然后发完消息它们才冒出来 —— 体验割裂。
///
/// 本命令让「选中 agent」这一步就把会话建好，于是选择器立刻可用，且后续
/// `agent_stream` 会走续聊分支复用同一个会话（`manager.owns` 命中）。
///
/// # 与 `agent_chat_resume` 的区别
///
/// 后者接一个**已存在**的 native 会话（读它的历史）；这里开一个**全新**会话。
/// 两者都静默（`context.prompt` 为空），共用同一条 pipeline。
#[tauri::command]
pub async fn agent_chat_open(
    req: StreamRequest,
    state: State<'_, AppStateWrapper>,
    app_handle: tauri::AppHandle,
) -> Result<String, AppError> {
    log::info!(
        "[agent_chat_open] Opening silent session for agent {} project {}",
        req.agent_id,
        req.project_id()
    );

    let (agent, session_id, context) = resolve_session_context(&state, &req, true).await?;

    let adapter = adapter_for(&agent)?;
    let session = adapter.create(&context).await?;
    let cursor = build_resume_cursor(&req, &session_id, &context.cwd);
    spawn_session_pipeline(
        &state,
        &app_handle,
        &req,
        session_id.clone(),
        session,
        AGENT_CHAT_EVENT,
        Some(cursor),
        &context.cwd,
        // 静默建连：既没有用户输入也没有历史，侧栏先不列。
        ChatRegistrationKind::Silent,
    );

    Ok(session_id)
}
