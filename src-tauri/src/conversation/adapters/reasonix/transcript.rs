//! Reasonix 转录加载（主 `*.jsonl` 与兄弟 `*.events.jsonl`）与内容文本抽取。

use std::path::Path;

use crate::conversation::adapters::read_jsonl;

use super::paths::events_path_for;

/// Rebuild full message list from Reasonix event log (`replace` + `append`).
///
/// Returns `None` if the events file is missing, empty, or yields fewer useful
/// chat rows than the main transcript (fallback to main jsonl).
fn load_messages_from_events(jsonl: &Path) -> Option<Vec<serde_json::Value>> {
    let events_path = events_path_for(jsonl);
    if !events_path.is_file() {
        return None;
    }
    let entries = read_jsonl(&events_path).ok()?;
    if entries.is_empty() {
        return None;
    }

    let mut messages: Vec<serde_json::Value> = Vec::new();
    for entry in entries {
        let op = entry.get("type").and_then(|v| v.as_str()).unwrap_or("");
        match op {
            "replace" => {
                if let Some(arr) = entry.get("messages").and_then(|v| v.as_array()) {
                    messages = arr.clone();
                }
            }
            "append" => {
                if let Some(arr) = entry.get("messages").and_then(|v| v.as_array()) {
                    messages.extend(arr.iter().cloned());
                }
            }
            _ => {}
        }
    }

    if messages.is_empty() {
        return None;
    }
    Some(messages)
}

/// Count user/assistant/tool rows that would produce UI content.
fn chat_entry_weight(entries: &[serde_json::Value]) -> usize {
    entries
        .iter()
        .filter(|e| {
            matches!(
                e.get("role").and_then(|v| v.as_str()),
                Some("user") | Some("assistant") | Some("tool")
            )
        })
        .count()
}

/// Choose the richest message source: events log when it has more chat rows.
pub(super) fn load_transcript_entries(jsonl: &Path) -> Vec<serde_json::Value> {
    let main = read_jsonl(jsonl).unwrap_or_default();
    let main_w = chat_entry_weight(&main);
    if let Some(from_events) = load_messages_from_events(jsonl) {
        let ev_w = chat_entry_weight(&from_events);
        // Prefer events when strictly richer (typical multi-turn sessions).
        if ev_w > main_w {
            return from_events;
        }
    }
    main
}

pub(super) fn content_as_text(content: &serde_json::Value) -> String {
    match content {
        serde_json::Value::String(s) => s.clone(),
        serde_json::Value::Array(arr) => {
            let mut out = String::new();
            for part in arr {
                if let Some(t) = part.get("text").and_then(|v| v.as_str()) {
                    if !out.is_empty() {
                        out.push('\n');
                    }
                    out.push_str(t);
                } else if let Some(s) = part.as_str() {
                    if !out.is_empty() {
                        out.push('\n');
                    }
                    out.push_str(s);
                }
            }
            out
        }
        serde_json::Value::Null => String::new(),
        other => other.to_string(),
    }
}

/// Strip Reasonix harness wrappers from the first user message so the UI shows the real ask.
///
/// Real sessions often wrap the human prompt after blocks like:
/// `<reasoning-language>…</reasoning-language>`, `<response-language>…`, `[Plan mode …]`.
pub(super) fn extract_human_user_prompt(raw: &str) -> String {
    let s = raw.trim();
    if s.is_empty() {
        return String::new();
    }

    // Prefer text after the last closing harness tag / plan-mode bracket block.
    let markers = [
        "</response-language>",
        "</reasoning-language>",
        "</capability-route>",
        "[Plan mode",
    ];
    let mut cut = 0usize;
    for m in markers {
        if let Some(idx) = s.rfind(m) {
            let after = idx + m.len();
            // For "[Plan mode …]" skip to matching closing `]`
            let after = if m.starts_with('[') {
                s[after..].find(']').map(|j| after + j + 1).unwrap_or(after)
            } else {
                after
            };
            if after > cut {
                cut = after;
            }
        }
    }

    let candidate = s[cut..].trim();
    if candidate.len() >= 8 {
        return candidate.to_string();
    }
    // Fallback: last non-empty paragraph
    s.rsplit("\n\n")
        .map(str::trim)
        .find(|p| p.len() >= 8 && !p.starts_with('<') && !p.starts_with('['))
        .unwrap_or(s)
        .to_string()
}

pub(super) fn parse_tool_arguments(args: &serde_json::Value) -> serde_json::Value {
    match args {
        serde_json::Value::String(s) => serde_json::from_str(s).unwrap_or_else(|_| args.clone()),
        other => other.clone(),
    }
}
