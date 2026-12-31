//! Pi rpc 会话构造：握手 + 事件队列初始化 + 请求 pump 启动。
//!

use std::collections::VecDeque;
use std::sync::{Arc, Mutex as StdMutex};

use serde_json::{json, Value};
use tokio::sync::mpsc;

use super::super::config::{
    levels_from_response, models_from_response, project_config_options, CurrentSelection,
};
use super::super::process::PiRpcProcess;
use super::request::handle_request;
use super::state::PiSession;
use crate::agent::chat::adapter::session_config::ConfigOptionsState;
use crate::agent::chat::adapter::AgentContext;
use crate::agent::chat::capabilities::ChatCapabilities;
use crate::agent::chat::events::{Capabilities, ContextManifest, SessionRequest, StreamEvent};
use crate::common::agent::types::ModelInfo;
use crate::common::error::AppError;

impl PiSession {
    /// 握手 + 事件队列初始化 + 请求 pump 启动。
    ///
    /// 与 spawn 拆开（spawn 在 `PiRpcAdapter::spawn_process`）是为了让测试注入假连接
    /// —— 否则测试只能复制一遍握手逻辑，实现被改坏时测试仍绿（本项目已踩过这个坑）。
    pub async fn start_with(
        proc: PiRpcProcess,
        ctx: &AgentContext,
        caps: ChatCapabilities,
    ) -> Result<Self, AppError> {
        // 握手失败时附上 pi 自己的 stderr 尾部（如 `No session found matching '<id>'`）
        // —— 否则用户只会看到一句「超时」或「响应通道关闭」，而真实原因就在 stderr 里。
        let Handshake {
            models,
            levels,
            current,
            native_session_id,
        } = match handshake(&proc).await {
            Ok(hs) => hs,
            Err(e) => return Err(proc.annotate(e).await),
        };

        let configs = Arc::new(ConfigOptionsState::new(project_config_options(
            &models,
            &levels,
            Some(&current),
        )));
        let pending_approvals = Arc::new(StdMutex::new(std::collections::HashMap::new()));
        // 事件流先取走：握手已用完 response 通道，后续全由会话消费。
        let events = proc.take_events().ok_or_else(|| {
            AppError::Agent("pi-rpc: event stream already taken by another consumer".into())
        })?;
        let proc = Arc::new(proc);

        // ── 首轮 prompt ────────────────────────────────────────────────
        //
        // `agent_stream` 首次调用把用户的 prompt 放在 `ctx.prompt` 里，期望
        // `create()` 内部消费 —— ACP（`acp/adapter.rs`）与 DeepSeek（`deepseek.rs`）
        // 都在这一步发首轮。
        //
        // 不在这里发，首条消息就此丢失：`agent_stream` 只在**续聊**分支
        //（`session_id` 非空）走 `manager.send()`；新建会话时它不做第二次派发。
        // 表现是「发了消息、界面停在 thinking、pi 侧从未收到 prompt」。
        if !ctx.prompt.is_empty() {
            proc.send(json!({"type": "prompt", "message": ctx.prompt}))
                .await?;
        }

        let mut pending = VecDeque::new();
        // 生命周期事件由适配器立即发（与 agent 自身输出无关），与 ACP 同契约。
        pending.push_back(StreamEvent::SessionStart {
            session_id: ctx.session_id.clone(),
            agent: ctx.agent_id.clone(),
            model: current.model_id.clone(),
            config_options: configs.snapshot(),
            // 由能力快照派生（`PiRpcAdapter::chat_capabilities`）：
            // `select`/`confirm` → 审批；`get_state.sessionId` → resume。
            // 传入的快照来自适配器，握手阶段拿不到 `&self`，故名由调用方透传。
            capabilities: Capabilities::from_chat_capabilities(caps, false, false),
        });
        pending.push_back(StreamEvent::ContextInit {
            session_id: ctx.session_id.clone(),
            manifest: ContextManifest {
                cwd: ctx.cwd.clone(),
                project_name: ctx.project_name.clone(),
                env: ctx.env.clone(),
                skills: ctx.skills.clone(),
                files: ctx.files.clone(),
                mode: ctx.mode.clone(),
                workspace_key: ctx.workspace_key(),
            },
        });

        // ── 请求 pump ──────────────────────────────────────────────────
        //
        // 与 `DeepSeekHarnessAdapter` 同构：同一份会话状态用 `Arc` 共享给
        // 独立 task，于是 manager 路由进来的请求（`Turn` / `Approve` /
        // `SetConfigOption`）与 `send()` 走同一套处理，不会各自看到半张状态。
        let (request_tx, mut request_rx) = mpsc::channel::<SessionRequest>(64);
        let (out_tx, request_events) = mpsc::channel::<StreamEvent>(64);
        {
            let proc = Arc::clone(&proc);
            let configs = Arc::clone(&configs);
            let approvals = Arc::clone(&pending_approvals);
            let sid = ctx.session_id.clone();
            tokio::spawn(async move {
                while let Some(req) = request_rx.recv().await {
                    let result = handle_request(&proc, &configs, &approvals, &sid, req).await;
                    let events = match result {
                        Ok(events) => events,
                        Err(e) => {
                            log::warn!("[pi-rpc] request failed: {e}");
                            vec![StreamEvent::Error {
                                session_id: sid.clone(),
                                kind: crate::agent::chat::events::ErrorKind::Agent,
                                code: "E_REQUEST".into(),
                                message: e.to_string(),
                            }]
                        }
                    };
                    for ev in events {
                        if out_tx.send(ev).await.is_err() {
                            return;
                        }
                    }
                }
            });
        }

        Ok(Self {
            proc,
            events: Some(events),
            session_id: ctx.session_id.clone(),
            native_session_id,
            pending_approvals,
            configs,
            turn_failed: false,
            stats_pull_pending: false,
            pending,
            request_events: Some(request_events),
            request_tx,
        })
    }
}

/// 握手结果：三份会话级查询的产物（模型 / 档位 / 当前选择 + pi 自己的会话 id）。
///
/// 抽成结构体只为了让 [`handshake`] 能把它们一次交付出去 —— 不引入任何行为。
struct Handshake {
    models: Vec<ModelInfo>,
    levels: Vec<String>,
    current: CurrentSelection,
    /// `get_state.sessionId` —— pi 自己回报的权威会话 id。
    native_session_id: Option<String>,
}

/// 三段握手查询（**纯 I/O 序列**，不持有状态）。
///
/// 抽成自由函数是为了让 [`PiSession::start_with`] 的 `map_err(annotate)` 只写一次，
/// 且测试可以拿假连接直测失败路径（`from_split_with_stderr`）。
async fn handshake(proc: &PiRpcProcess) -> Result<Handshake, AppError> {
    let data = proc
        .request(json!({"type": "get_available_models"}), None)
        .await?;
    let models = models_from_response(&data);

    let data = proc
        .request(json!({"type": "get_available_thinking_levels"}), None)
        .await?;
    let levels = levels_from_response(&data);

    let data = proc.request(json!({"type": "get_state"}), None).await?;
    Ok(Handshake {
        models,
        levels,
        current: CurrentSelection::from_state(&data),
        native_session_id: data
            .get("sessionId")
            .and_then(Value::as_str)
            .map(str::to_string),
    })
}
