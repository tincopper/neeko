//! Codex 记录 → 聊天视图的投影：正文消息（`ParsedMessage`，含工具调用/结果与思考块）
//! 与预览 / 计数用的 `(role, text)` 对。

use crate::common::text::strip_ansi;
use crate::conversation::adapter::ParsedMessage;
use crate::conversation::adapters::parse_timestamp;
use crate::conversation::normalize::is_harness_injected_user_turn;
use crate::conversation::types::MessageBlock;

/// Extract plain text from Codex message content (string | content blocks array).
fn extract_message_text(content: &serde_json::Value) -> String {
    match content {
        serde_json::Value::String(s) => s.clone(),
        serde_json::Value::Array(parts) => {
            let mut out = String::new();
            for part in parts {
                let part_type = part.get("type").and_then(|v| v.as_str()).unwrap_or("");
                if matches!(
                    part_type,
                    "input_text" | "output_text" | "text" | "input_image"
                ) {
                    if let Some(t) = part.get("text").and_then(|v| v.as_str()) {
                        if !out.is_empty() {
                            out.push('\n');
                        }
                        out.push_str(t);
                    }
                }
            }
            out
        }
        _ => String::new(),
    }
}

/// Whether text is harness / system injection (reuse shared normalize rules + Codex extras).
///
/// Aligns with orca text-normalization: suppress `# AGENTS.md instructions` and
/// `<INSTRUCTIONS>` whole turns, plus Codex sandbox/bootstrap dumps.
pub(super) fn looks_like_injected_context(text: &str) -> bool {
    if is_harness_injected_user_turn(text) {
        return true;
    }
    let t = text.trim_start();
    let lower = t.to_ascii_lowercase();
    lower.starts_with("# agents.md instructions")
        || lower.starts_with("<instructions>")
        || lower.starts_with("<permissions instructions>")
        || lower.starts_with("<trellis-bootstrap>")
}

/// 把 Codex 记录映射成正文视图消息（`parse_meta` 与 `parse_messages` 共用同一次遍历语义，
/// 保证列表徽标与正文条数一致）。
pub(super) fn collect_codex_messages(entries: &[serde_json::Value]) -> Vec<ParsedMessage> {
    let mut messages = Vec::new();
    let mut seq = 0u32;

    for entry in entries {
        let entry_type = entry.get("type").and_then(|v| v.as_str()).unwrap_or("");
        let timestamp = entry
            .get("timestamp")
            .and_then(parse_timestamp)
            .unwrap_or(0);

        match entry_type {
            // ── Current format: response_item message ───────────────
            "response_item" => {
                let payload = entry
                    .get("payload")
                    .cloned()
                    .unwrap_or(serde_json::Value::Null);
                let payload_type = payload.get("type").and_then(|v| v.as_str()).unwrap_or("");

                match payload_type {
                    "message" => {
                        let role = payload
                            .get("role")
                            .and_then(|v| v.as_str())
                            .unwrap_or("assistant");
                        // Skip pure developer system prompts in the viewer
                        if role == "developer" || role == "system" {
                            continue;
                        }
                        let content_val = payload
                            .get("content")
                            .cloned()
                            .unwrap_or(serde_json::Value::Null);
                        let text = extract_message_text(&content_val);
                        // Legacy delta fallback
                        let text = if text.is_empty() {
                            payload
                                .get("delta")
                                .and_then(|v| v.as_str())
                                .unwrap_or("")
                                .to_string()
                        } else {
                            text
                        };
                        let cleaned = strip_ansi(text.trim());
                        if cleaned.is_empty() || looks_like_injected_context(&cleaned) {
                            continue;
                        }
                        let role_out = if role == "user" { "user" } else { "assistant" };
                        messages.push(ParsedMessage {
                            role: role_out.to_string(),
                            content: cleaned.clone(),
                            blocks: vec![MessageBlock::Text { text: cleaned }],
                            model: None,
                            timestamp,
                            seq,
                        });
                        seq = seq.saturating_add(1);
                    }
                    "function_call" | "custom_tool_call" => {
                        let id = payload
                            .get("call_id")
                            .or_else(|| payload.get("id"))
                            .and_then(|v| v.as_str())
                            .unwrap_or("tool")
                            .to_string();
                        let name = payload
                            .get("name")
                            .and_then(|v| v.as_str())
                            .unwrap_or("tool")
                            .to_string();
                        let input = payload
                            .get("arguments")
                            .cloned()
                            .or_else(|| payload.get("input").cloned())
                            .unwrap_or(serde_json::Value::Null);
                        // arguments often a JSON string
                        let input = if let serde_json::Value::String(s) = &input {
                            serde_json::from_str(s).unwrap_or(input.clone())
                        } else {
                            input
                        };
                        messages.push(ParsedMessage {
                            role: "assistant".to_string(),
                            content: format!("[tool:{name}]"),
                            blocks: vec![MessageBlock::ToolUse { id, name, input }],
                            model: None,
                            timestamp,
                            seq,
                        });
                        seq = seq.saturating_add(1);
                    }
                    "function_call_output" | "custom_tool_call_output" => {
                        let tool_use_id = payload
                            .get("call_id")
                            .and_then(|v| v.as_str())
                            .unwrap_or("")
                            .to_string();
                        let content = payload
                            .get("output")
                            .and_then(|v| v.as_str())
                            .unwrap_or("")
                            .to_string();
                        let cleaned = strip_ansi(&content);
                        if cleaned.trim().is_empty() {
                            continue;
                        }
                        // Truncate huge tool outputs for UI
                        let cleaned = if cleaned.chars().count() > 4000 {
                            format!("{}…", cleaned.chars().take(4000).collect::<String>())
                        } else {
                            cleaned
                        };
                        messages.push(ParsedMessage {
                            role: "assistant".to_string(),
                            content: cleaned.clone(),
                            blocks: vec![MessageBlock::ToolResult {
                                tool_use_id,
                                content: cleaned,
                                is_error: false,
                            }],
                            model: None,
                            timestamp,
                            seq,
                        });
                        seq = seq.saturating_add(1);
                    }
                    "reasoning" => {
                        let thinking = payload
                            .pointer("/summary/0/text")
                            .and_then(|v| v.as_str())
                            .or_else(|| payload.get("content").and_then(|v| v.as_str()))
                            .unwrap_or("");
                        let cleaned = strip_ansi(thinking.trim());
                        if cleaned.is_empty() {
                            continue;
                        }
                        messages.push(ParsedMessage {
                            role: "assistant".to_string(),
                            content: cleaned.clone(),
                            blocks: vec![MessageBlock::Thinking { thinking: cleaned }],
                            model: None,
                            timestamp,
                            seq,
                        });
                        seq = seq.saturating_add(1);
                    }
                    _ => {}
                }
            }
            // ── Legacy: turn_context.transcript ─────────────────────
            "turn_context" => {
                let content = entry
                    .pointer("/payload/transcript")
                    .or_else(|| entry.get("transcript"))
                    .and_then(|v| v.as_str())
                    .unwrap_or("");
                let cleaned = strip_ansi(content);
                if cleaned.is_empty() {
                    continue;
                }
                messages.push(ParsedMessage {
                    role: "user".to_string(),
                    content: cleaned.clone(),
                    blocks: vec![MessageBlock::Text { text: cleaned }],
                    model: None,
                    timestamp,
                    seq,
                });
                seq = seq.saturating_add(1);
            }
            // Prefer not to double-count event_msg if response_item already has messages.
            // Only used as fallback when no response_item messages collected yet — handled after loop.
            _ => {}
        }
    }

    // Fallback: if no chat messages from response_item/turn_context, use event_msg
    if messages.is_empty() {
        for entry in entries {
            if entry.get("type").and_then(|v| v.as_str()) != Some("event_msg") {
                continue;
            }
            let pl = entry
                .get("payload")
                .cloned()
                .unwrap_or(serde_json::Value::Null);
            let et = pl.get("type").and_then(|v| v.as_str()).unwrap_or("");
            let (role, text) = match et {
                "user_message" => (
                    "user",
                    pl.get("message").and_then(|v| v.as_str()).unwrap_or(""),
                ),
                "agent_message" => (
                    "assistant",
                    pl.get("message").and_then(|v| v.as_str()).unwrap_or(""),
                ),
                _ => continue,
            };
            let cleaned = strip_ansi(text.trim());
            if cleaned.is_empty() || looks_like_injected_context(&cleaned) {
                continue;
            }
            let ts = entry
                .get("timestamp")
                .and_then(parse_timestamp)
                .unwrap_or(0);
            messages.push(ParsedMessage {
                role: role.to_string(),
                content: cleaned.clone(),
                blocks: vec![MessageBlock::Text { text: cleaned }],
                model: None,
                timestamp: ts,
                seq,
            });
            seq = seq.saturating_add(1);
        }
    }

    messages
}

/// Collect (role, text) pairs for preview / counts from current + legacy formats.
pub(super) fn collect_chat_text_pairs(entries: &[serde_json::Value]) -> Vec<(String, String)> {
    let mut pairs = Vec::new();

    for e in entries {
        let t = e.get("type").and_then(|v| v.as_str()).unwrap_or("");
        match t {
            "response_item" => {
                let pl = e.get("payload").cloned().unwrap_or(serde_json::Value::Null);
                if pl.get("type").and_then(|v| v.as_str()) != Some("message") {
                    continue;
                }
                let role = pl.get("role").and_then(|v| v.as_str()).unwrap_or("");
                if role != "user" && role != "assistant" {
                    continue;
                }
                let text =
                    extract_message_text(pl.get("content").unwrap_or(&serde_json::Value::Null));
                let text = if text.is_empty() {
                    pl.get("delta")
                        .and_then(|v| v.as_str())
                        .unwrap_or("")
                        .to_string()
                } else {
                    text
                };
                let text = text.trim().to_string();
                if text.is_empty() || looks_like_injected_context(&text) {
                    continue;
                }
                pairs.push((role.to_string(), text));
            }
            "turn_context" => {
                if let Some(text) = e
                    .pointer("/payload/transcript")
                    .and_then(|v| v.as_str())
                    .or_else(|| e.get("transcript").and_then(|v| v.as_str()))
                {
                    let text = text.trim().to_string();
                    if !text.is_empty() {
                        pairs.push(("user".to_string(), text));
                    }
                }
            }
            "event_msg" => {
                // Only if we still have nothing — filled after loop if pairs empty
            }
            _ => {}
        }
    }

    if pairs.is_empty() {
        for e in entries {
            if e.get("type").and_then(|v| v.as_str()) != Some("event_msg") {
                continue;
            }
            let pl = e.get("payload").cloned().unwrap_or(serde_json::Value::Null);
            let et = pl.get("type").and_then(|v| v.as_str()).unwrap_or("");
            let (role, text) = match et {
                "user_message" => (
                    "user",
                    pl.get("message").and_then(|v| v.as_str()).unwrap_or(""),
                ),
                "agent_message" => (
                    "assistant",
                    pl.get("message").and_then(|v| v.as_str()).unwrap_or(""),
                ),
                _ => continue,
            };
            let text = text.trim().to_string();
            if text.is_empty() || looks_like_injected_context(&text) {
                continue;
            }
            pairs.push((role.to_string(), text));
        }
    }

    pairs
}
