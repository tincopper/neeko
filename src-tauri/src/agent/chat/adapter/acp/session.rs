use std::collections::HashMap;
use std::sync::Mutex;

use async_trait::async_trait;
use tokio::io::{AsyncReadExt, BufReader};
use tokio::sync::mpsc;

use crate::agent::chat::adapter::acp_config;
use crate::agent::chat::adapter::AgentSession;
use crate::agent::chat::events::{SessionRequest, StreamEvent, TurnEndReason};
use crate::common::agent::chat_launch::WireFormat;
use crate::common::error::AppError;

use super::framing::try_decode_frame;
use super::translate::{session_update_kind, translate_notification, translate_permission_request};

/// Read frames until the response matching `id` arrives; returns its `result`.
pub(super) async fn wait_for_response(
    reader: &mut BufReader<impl tokio::io::AsyncRead + Unpin>,
    id: i64,
    wire_format: WireFormat,
) -> Result<serde_json::Value, AppError> {
    let mut buf: Vec<u8> = Vec::new();
    let mut chunk = [0u8; 4096];
    loop {
        let n = reader
            .read(&mut chunk)
            .await
            .map_err(|e| AppError::Io(format!("acp read: {e}")))?;
        if n == 0 {
            return Err(AppError::Io("acp stream closed during handshake".into()));
        }
        buf.extend_from_slice(&chunk[..n]);
        while let Some((body, consumed)) = try_decode_frame(&buf, wire_format) {
            buf.drain(..consumed);
            let v: serde_json::Value = serde_json::from_str(&body)
                .map_err(|e| AppError::Io(format!("acp bad json: {e}")))?;
            if v.get("id").and_then(|i| i.as_i64()) == Some(id) {
                if let Some(err) = v.get("error") {
                    return Err(AppError::Io(format!("acp rpc error: {err}")));
                }
                return v
                    .get("result")
                    .cloned()
                    .ok_or_else(|| AppError::Io("acp response missing result".into()));
            }
        }
    }
}

/// Dispatch one inbound JSON-RPC message (notification, server request, or client response).
pub(super) fn handle_inbound(
    body: &str,
    session_id: &str,
    pending: &Mutex<HashMap<String, i64>>,
    configs: &acp_config::ConfigOptionsState,
) -> Vec<StreamEvent> {
    let Ok(v) = serde_json::from_str::<serde_json::Value>(body) else {
        return Vec::new();
    };

    // Server → client requests / notifications carry a `method`. They may also
    // carry an `id` (JSON-RPC server request, e.g. `session/request_permission`)
    // — the method must be dispatched before the response branch below, which
    // would otherwise drop id-bearing requests.
    if let Some(method) = v.get("method").and_then(|m| m.as_str()) {
        let Some(params) = v.get("params") else {
            return Vec::new();
        };
        return match method {
            "session/update" => {
                // snapshot 是全量配置深克隆，而 session/update 同时承载高频的
                // text delta —— 先窥探变体名，只在 usage_update（唯一消费
                // current_model 的分支，与 translate_notification 的对应 match
                // 臂同键）时才取快照。
                let current_model = if session_update_kind(params) == Some("usage_update") {
                    acp_config::current_model_from_config(&configs.snapshot())
                } else {
                    None
                };
                translate_notification(session_id, params, current_model.as_deref())
                    .into_iter()
                    .collect()
            }
            "session/request_permission" => {
                let id = v.get("id").and_then(|i| i.as_i64()).unwrap_or(0);
                translate_permission_request(session_id, id, params, pending)
                    .into_iter()
                    .collect()
            }
            _ => Vec::new(),
        };
    }

    // Responses to our client requests (messages with `id` and `result`).
    if let Some(id) = v.get("id").and_then(|i| i.as_i64()) {
        if let Some(result) = v.get("result") {
            // 响应里可能同时带 `configOptions` 与 `stopReason`（协议未禁止）。
            // **先处理状态同步、再判回合结束**，但两者不能互相 early-return ——
            // 若在 configOptions 分支直接 return，回合永远不会结束，UI 会一直停在
            // 「思考中」。所以这里先把配置状态落定，再走回合判定。
            //
            // `session/set_config_option` 的响应携带**全量**配置（协议强制），
            // 必须整体替换：换模型可能连带改变 thought_level 的可选项，局部合并会
            // 留下与真实状态不符的陈旧项。
            let config_update = result
                .get("configOptions")
                .and_then(|raw| {
                    serde_json::from_value::<Vec<acp_config::SessionConfigOption>>(raw.clone()).ok()
                })
                .map(|options| {
                    configs.replace(options.clone());
                    StreamEvent::ConfigOptionUpdate {
                        session_id: session_id.into(),
                        config_options: options,
                    }
                });

            // 两个事件可以同时存在（协议未禁止），**都发**。
            // 返回 `Option` 的实现必须二选一，无论选哪个都会丢事件：丢 TurnEnd →
            // 回合永不结束（UI 卡在「思考中」）；丢 ConfigOptionUpdate → 前端与
            // agent 的真实配置分叉。改成返回序列后这个取舍消失。
            let mut events = Vec::with_capacity(2);
            if result.get("stopReason").is_some() {
                log::info!("[AcpAdapter handle_inbound] turn ended with id={}", id);
                events.push(StreamEvent::TurnEnd {
                    session_id: session_id.into(),
                    turn_id: String::new(),
                    reason: TurnEndReason::Completed,
                });
            }
            if let Some(update) = config_update {
                events.push(update);
            }
            return events;
        }
        // Other responses are ignored (e.g. session/new acknowledgments).
        return Vec::new();
    }

    Vec::new()
}

/// A live ACP session.
pub(super) struct AcpSession {
    pub(super) event_rx: mpsc::Receiver<StreamEvent>,
    pub(super) request_tx: mpsc::Sender<SessionRequest>,
    pub(super) resume: Option<String>,
}

#[async_trait]
impl AgentSession for AcpSession {
    async fn next(&mut self) -> Option<Result<StreamEvent, AppError>> {
        self.event_rx.recv().await.map(Ok)
    }

    async fn send(&mut self, req: SessionRequest) -> Result<(), AppError> {
        self.request_tx
            .send(req)
            .await
            .map_err(|e| AppError::Io(format!("acp request channel closed: {e}")))
    }

    async fn cancel(&mut self) {
        let _ = self.send(SessionRequest::Cancel).await;
        self.event_rx.close();
    }

    fn resume_id(&self) -> Option<String> {
        self.resume.clone()
    }

    fn request_channel(&self) -> Option<mpsc::Sender<SessionRequest>> {
        Some(self.request_tx.clone())
    }
}
