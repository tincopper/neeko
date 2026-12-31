//! Agent Chat 会话启动的共享尾段：登记 live 会话 + 启动桥接事件泵。
//!
//! 三个启动入口（[`super::stream`] 的 `agent_stream` / `agent_chat_resume` /
//! `agent_chat_open`）都汇入这里，是 live-sessions 的唯一接线点。

use super::context::project_name;
use super::request::StreamRequest;
use crate::agent::chat::adapter::AgentSession;
use crate::agent::chat::bridge::AgentChatBridge;
use crate::agent::chat::events::{SequencedEvent, AGENT_CHAT_EVENT};
use crate::agent::chat::manager::SessionHandle;
use crate::agent::chat::notify;
use crate::agent::chat::session_store::ResumeCursor;
use crate::live_sessions::emit_changed;
use crate::live_sessions::lifecycle::unregister_and_notify as unregister_live_session;
use crate::live_sessions::wiring::chat::{
    register_and_notify as register_live_session, ChatRegistration, ChatRegistrationKind,
};
use crate::AppStateWrapper;
use tauri::Emitter;
use tauri::State;

/// Shared tail of `agent_stream` / `agent_chat_resume`:
/// persist the resume cursor (if any), register the live session, and start
/// the bridge pump. `event_name` selects the frontend event channel
/// (currently `AGENT_CHAT_EVENT`).
///
/// `cwd` 是该会话**已解析的执行根**：登记 live 条目时要它（`ResumeCursor.cwd`
/// 与「属于哪个单元」的判据同源），不在此处重新解析 —— 一次会话一个 cwd。
// 8 个参数是「一次会话启动」的完整状态（会话、通道、事件名、游标、cwd…）：
// 收进结构体只会把同一批字段再抄一遍（与既有 pipeline 函数同口径）。
#[allow(clippy::too_many_arguments)]
pub(crate) fn spawn_session_pipeline(
    state: &State<'_, AppStateWrapper>,
    app_handle: &tauri::AppHandle,
    req: &StreamRequest,
    session_id: String,
    session: Box<dyn AgentSession>,
    event_name: &'static str,
    cursor: Option<ResumeCursor>,
    cwd: &str,
    // 三种启动形态（见 `ChatRegistrationKind`）：`agent_stream` 发出第一条消息 ⇒ 登记即出现在
    // 侧栏；`agent_chat_resume` 恢复已有历史对话 ⇒ 直接可见；`agent_chat_open` 静默建连 ⇒ 不可见
    // （用户发第一条消息时由 `register_or_engage` 的 `report_first` 分支补上可见性与标题）。
    kind: ChatRegistrationKind,
) {
    if let Some(request_tx) = session.request_channel() {
        state.agent_chat_manager.register(
            session_id.clone(),
            SessionHandle {
                agent_id: req.agent_id.clone(),
                workspace: req.workspace.clone(),
                request_tx,
            },
            cursor,
        );
    }

    // live-sessions 注册（chat 是第一个生产者）：状态与标题的唯一事实源。
    // 只登记 chat 通道 —— 翻译会话是临时流，不该出现在侧栏。
    // 登记**先于**事件泵启动（顺序不变量：先 register 后产生信号）。
    let is_chat_channel = event_name == AGENT_CHAT_EVENT;
    let live = state.live_sessions.clone();
    if is_chat_channel {
        // `resume_id()` 必须在会话被移交给事件泵**之前**取：那是 adapter 声明的
        // 原生会话 id，侧栏行靠它铸 conversation 定位键；之后 session 已被 move 走。
        let native_session_id = session.resume_id();
        register_live_session(
            &live,
            app_handle,
            ChatRegistration {
                session_id: &session_id,
                agent_id: &req.agent_id,
                workspace: &req.workspace,
                cwd,
                topic: req.topic.as_deref(),
                prompt: &req.prompt,
                native_session_id: native_session_id.as_deref(),
                kind,
            },
        );
    }

    // Start bridge pump (emits to frontend via app_handle); unregister on exit.
    // 方案 B1（合帧）：bridge 按 16ms 窗口聚合成批 emit —— 一次 emit = 一次
    // evaluateJavaScript（macOS 上 Tauri 事件送达），batch 内事件一次送达，
    // eval 频率从「每增量一次」降到「每帧一次」。
    //
    // 通知旁路 sink（design T2，源 A）：仅 chat 通道订阅 —— 翻译事件不产生系统通知。
    // 投影是 agent 域知识（notify.rs），裁决/投递属应用级核心域（crate::notification）；
    // 锁内同步纯函数（微秒级）+ 异步投递，不反压主链路。
    let notify_ctx = (event_name == AGENT_CHAT_EVENT).then(|| {
        notify::SessionNotifyContext::new(
            session_id.clone(),
            req.agent_id.clone(),
            project_name(state, req.project_id()).unwrap_or_else(|_| req.project_id().to_string()),
            req.topic.clone(),
            &req.prompt,
        )
    });
    let center = state.notification.clone();
    let handle = app_handle.clone();
    let manager = state.agent_chat_manager.clone();
    let sid = session_id;
    let live_registry = live.clone();
    let live_sid = sid.clone();
    tauri::async_runtime::spawn(async move {
        let notify_handle = handle.clone();
        let visible_manager = manager.clone();
        let live_emit_handle = handle.clone();
        let live_exit_handle = handle.clone();
        let emit = move |seq_evs: Vec<SequencedEvent>| {
            let _ = handle.emit(event_name, &seq_evs);
            // live-sessions 逐事件投影（与通知投影并列、同一合帧批次）：
            // 状态真的变了才 bump 并通知前端 —— 审批往返等抖动不刷 IPC（R2.3）。
            // 只对 chat 通道观察：翻译会话从不登记，投进去只会得到一串「未知会话」日志。
            if is_chat_channel
                && crate::live_sessions::wiring::chat::observe(&live_registry, &live_sid, &seq_evs)
            {
                emit_changed(&live_emit_handle, live_registry.version());
            }
            let Some(ctx) = &notify_ctx else { return };
            let visible = visible_manager.visible_session();
            for seq in &seq_evs {
                if let Some(signal) = notify::project(&seq.event, ctx) {
                    let instance_visible =
                        visible.as_deref() == Some(signal.source.instance_id.as_str());
                    center.observe(&notify_handle, signal, instance_visible);
                }
                if notify::is_session_terminal(&seq.event) {
                    center.release_instance("agent", &ctx.session_id);
                }
            }
        };
        let _ = AgentChatBridge::run(sid.clone(), session, emit).await;
        manager.unregister(&sid);
        // 会话结束：从注册表注销（侧栏随之移除）。两步落盘并不是同一件事：
        // `manager.unregister` 把游标标 `Closed`（agent 域自己的状态词表），
        // 注册表的 `unregister` 才删掉侧栏行 —— 后者才是「重启后不再出现」的依据。
        // 先 Close 后删不会复活行（UPDATE 打在即将消失的行上，幂等）。
        if is_chat_channel {
            unregister_live_session(&live, Some(&live_exit_handle), &sid);
        }
    });
}
