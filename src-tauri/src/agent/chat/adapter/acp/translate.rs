use std::collections::HashMap;
use std::sync::Mutex;

use crate::agent::chat::adapter::acp_config;
use crate::agent::chat::events::{SessionRequest, StreamEvent, TurnEndReason, Usage};
use crate::common::agent::chat_launch::WireFormat;

use super::framing::next_rpc_id;

// ── Protocol translation (pure, testable) ───────────────────────────────────

/// `session/update` 通知的变体名（`update.sessionUpdate`）。
pub(super) fn session_update_kind(params: &serde_json::Value) -> Option<&str> {
    params
        .pointer("/update/sessionUpdate")
        .and_then(serde_json::Value::as_str)
}

/// Translate a `session/update` notification into a [`StreamEvent`].
///
/// `current_model` 只被 `usage_update` 变体消费：载荷不携带模型名，由调用点
/// 注入会话当前模型（`acp_config::current_model_from_config`，与 pi_rpc 同源，
/// 模型切换后保持新鲜）。
pub(super) fn translate_notification(
    session_id: &str,
    params: &serde_json::Value,
    current_model: Option<&str>,
) -> Option<StreamEvent> {
    let update = params.get("update")?;
    // 变体名只从 `session_update_kind` 一处读 —— `handle_inbound` 的窥探分支
    // 与这里的 match 臂共用同一个键，避免两处字面量漂移。
    let kind = session_update_kind(params)?;
    match kind {
        "agent_thought_chunk" => {
            let content = update.get("content")?;
            match content.get("type").and_then(|t| t.as_str()) {
                Some("text") => Some(StreamEvent::ReasoningDelta {
                    session_id: session_id.into(),
                    delta: content
                        .get("text")
                        .and_then(|v| v.as_str())
                        .unwrap_or("")
                        .into(),
                }),
                _ => None,
            }
        }
        "agent_message_chunk" => {
            let content = update.get("content")?;
            match content.get("type").and_then(|t| t.as_str()) {
                Some("text") => Some(StreamEvent::TextDelta {
                    session_id: session_id.into(),
                    delta: content
                        .get("text")
                        .and_then(|v| v.as_str())
                        .unwrap_or("")
                        .into(),
                }),
                _ => None, // image / other blocks: no text surface
            }
        }
        // agent 主动变更配置（典型场景：rate limit 时换模型）。协议要求视为全量。
        "config_option_update" => {
            let config_options = update
                .get("configOptions")
                .map(|v| {
                    serde_json::from_value::<Vec<acp_config::SessionConfigOption>>(v.clone())
                        .unwrap_or_default()
                })
                .unwrap_or_default();
            Some(StreamEvent::ConfigOptionUpdate {
                session_id: session_id.into(),
                config_options,
            })
        }
        "turn_end" => Some(StreamEvent::TurnEnd {
            session_id: session_id.into(),
            turn_id: update
                .get("turnId")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .into(),
            reason: match update
                .get("reason")
                .and_then(|r| r.get("kind"))
                .and_then(|k| k.as_str())
            {
                Some("error") => TurnEndReason::Error,
                Some("cancelled") | Some("cancel") => TurnEndReason::Stopped,
                _ => TurnEndReason::Completed,
            },
        }),
        "agent_idle" => Some(StreamEvent::TurnEnd {
            session_id: session_id.into(),
            turn_id: String::new(),
            reason: TurnEndReason::Completed,
        }),
        "tool_call" => Some(StreamEvent::ToolStart {
            session_id: session_id.into(),
            call_id: update
                .get("toolCallId")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .into(),
            name: update
                .get("toolName")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .into(),
            title: update
                .get("title")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .into(),
        }),
        "tool_output" => Some(StreamEvent::ToolOutput {
            session_id: session_id.into(),
            call_id: update
                .get("toolCallId")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .into(),
            output: update
                .get("output")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .into(),
        }),
        "tool_end" => Some(StreamEvent::ToolEnd {
            session_id: session_id.into(),
            call_id: update
                .get("toolCallId")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .into(),
            status: update
                .get("status")
                .and_then(|v| v.as_str())
                .unwrap_or("done")
                .into(),
        }),
        "command_run" => Some(StreamEvent::CommandRun {
            session_id: session_id.into(),
            call_id: update
                .get("toolCallId")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .into(),
            cwd: update
                .get("cwd")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .into(),
            cmd: update
                .get("command")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .into(),
        }),
        // RFDS session-usage（Completed 2026-06-05）：agent 主动推送当前上下文
        // 占用。`used`/`size` 均 required，缺任一忽略该条；无有意义窗口上限的
        // agent 不发该变体。`cost` 本期忽略（协议无对应字段，未来扩展点）。
        "usage_update" => {
            let used = update.get("used").and_then(token_count)?;
            let size = update.get("size").and_then(token_count)?;
            Some(StreamEvent::Meta {
                session_id: session_id.into(),
                model: current_model.map(str::to_string),
                // 协议无 cache 计数（拆分在 draft RFD end-turn-token-usage），
                // cache 字段留 None —— 前端命中率行按缺失降级。
                usage: Some(Usage {
                    input_tokens: None,
                    output_tokens: None,
                    context_tokens: Some(used),
                    context_limit: Some(size),
                    cache_read_tokens: None,
                    cache_write_tokens: None,
                }),
            })
        }
        _ => None,
    }
}

/// 解析 token 计数字段。
///
/// JSON number 可能由浮点类型产生，`as_u64` 对 `53000.0` 直接失败 —— 静默丢
/// 整条 usage 更新的失败模式难排障，失败后回退 `as_f64` 截断。负数 / NaN /
/// 无穷不是合法计数（饱和转换会把它们变 0），返回 `None` 拒绝。
fn token_count(v: &serde_json::Value) -> Option<u64> {
    if let Some(n) = v.as_u64() {
        return Some(n);
    }
    let f = v.as_f64()?;
    if !(f.is_finite() && f >= 0.0) {
        return None;
    }
    // 刻意截断：协议值实际总是整数，浮点只是 JSON 生产者的类型形态；
    // 符号损失已由上面的 `f >= 0.0` 门控排除。
    #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
    let n = f as u64;
    Some(n)
}

/// Translate a `session/request_permission` request (server → client) into a
/// [`StreamEvent::RequestApproval`]. Also records `call_id → rpc id` so the
/// approval reply can target the right request.
pub(super) fn translate_permission_request(
    session_id: &str,
    id: i64,
    params: &serde_json::Value,
    pending: &Mutex<HashMap<String, i64>>,
) -> Option<StreamEvent> {
    let tool_call = params.get("toolCall")?;
    let call_id = tool_call.get("toolCallId")?.as_str()?.to_string();
    if let Ok(mut map) = pending.lock() {
        map.insert(call_id.clone(), id);
    }
    let title = params
        .get("title")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let prompt = params
        .get("explanation")
        .and_then(|v| v.as_str())
        .unwrap_or("Allow this action?")
        .to_string();
    Some(StreamEvent::RequestApproval {
        session_id: session_id.into(),
        call_id,
        tool: tool_call
            .get("toolName")
            .and_then(|v| v.as_str())
            .unwrap_or("tool")
            .into(),
        title,
        prompt,
        diff: params
            .get("diff")
            .and_then(|v| v.as_str())
            .map(String::from),
        cmd: params.get("cmd").and_then(|v| v.as_str()).map(String::from),
    })
}

/// Serialize a [`SessionRequest`] into the JSON-RPC frames to write to stdin.
///
/// 返回**序列**而不是单帧：ACP 的模型选择是会话级的（`session/set_config_option`），
/// 不是 `session/prompt` 的参数。所以「本轮换模型」必须先发一次 set_config_option，
/// 等它落定后再发 prompt —— 一个请求对应两个帧。返回单帧的实现只能二选一：
/// 要么静默丢掉模型（旧行为），要么把 prompt 发在切换之前（模型不生效）。
pub(super) fn request_to_jsonrpc(
    session_id: &str,
    req: &SessionRequest,
    pending: &Mutex<HashMap<String, i64>>,
    wire_format: WireFormat,
    configs: &acp_config::ConfigOptionsState,
) -> Vec<serde_json::Value> {
    match req {
        SessionRequest::Cancel => {
            // OpenCode uses session/close instead of session/cancel.
            let method = if wire_format == WireFormat::Ndjson {
                "session/close"
            } else {
                "session/cancel"
            };
            vec![serde_json::json!({
                "jsonrpc": "2.0",
                "id": next_rpc_id(),
                "method": method,
                "params": { "sessionId": session_id }
            })]
        }
        SessionRequest::Approve { call_id, allow } => {
            let Some(id) = pending.lock().ok().and_then(|p| p.get(call_id).copied()) else {
                return Vec::new();
            };
            vec![serde_json::json!({
                "jsonrpc": "2.0",
                "id": id,
                "result": {
                    "outcome": if *allow { "allow-once" } else { "reject-once" }
                }
            })]
        }
        SessionRequest::Input { turn_id, prompt } => vec![serde_json::json!({
            "jsonrpc": "2.0",
            "id": next_rpc_id(),
            "method": "session/prompt",
            "params": {
                "sessionId": session_id,
                "prompt": [
                    { "type": "text", "text": format!("[{turn_id}] {prompt}") }
                ]
            }
        })],
        // ACP 的模型选择是**会话级**（`session/set_config_option`），不是 per-turn 参数。
        // 因此本轮若带 model_id，必须先切配置再发 prompt —— 顺序反了模型就不生效。
        SessionRequest::Turn { prompt, model_id } => {
            let mut frames = Vec::with_capacity(2);
            // 换模型的入口共享同一套判定（见 `switch_model_frames`）。
            // 注意 `SetConfigOption` **不走这里** —— 它的 `configId` 直接来自前端渲染时
            // 那份 `configOptions` 的真实 `option.id`，本就不需要「按 category 定位」。
            if let Some(model_id) = model_id {
                if let Some(frame) = configs
                    .switch_model_frames(next_rpc_id(), session_id, model_id)
                    .into_frame()
                {
                    frames.push(frame);
                }
            }
            frames.push(serde_json::json!({
                "jsonrpc": "2.0",
                "id": next_rpc_id(),
                "method": "session/prompt",
                "params": {
                    "sessionId": session_id,
                    "prompt": [ { "type": "text", "text": prompt } ]
                }
            }));
            frames
        }
        // 用户在 popover 里改 `model_config` / `thought_level` 项：与模型切换同一条写入通道。
        SessionRequest::SetConfigOption { config_id, value } => {
            vec![acp_config::set_config_option_request(
                next_rpc_id(),
                session_id,
                config_id,
                value,
            )]
        }
        // ACP has no mid-session context rebind; ignored (page keeps state).
        SessionRequest::ContextSet { .. } | SessionRequest::Pause | SessionRequest::Resume => {
            Vec::new()
        }
    }
}
