use serde_json::json;
use tokio::io::AsyncWrite;

use super::config::SESSION_ID;
use super::framing::send;

pub(super) async fn update_chunk<W: AsyncWrite + Unpin>(writer: &mut W, text: &str) {
    // 追加换行：真实 Agent（opencode / claude-code 等）的文本流按行/段落分隔，
    // mock 必须保持一致，否则前端把整段粘成一行，命令执行内容无法单独成行。
    let mut chunk = text.to_string();
    if !chunk.ends_with('\n') {
        chunk.push('\n');
    }
    send(
        writer,
        &json!({
            "jsonrpc": "2.0",
            "method": "session/update",
            "params": {
                "sessionId": SESSION_ID,
                "update": {
                    "sessionUpdate": "agent_message_chunk",
                    "content": { "type": "text", "text": chunk }
                }
            }
        }),
    )
    .await;
}

/// Emit a `tool_call` notification (tool start).
pub(super) async fn tool_call<W: AsyncWrite + Unpin>(
    writer: &mut W,
    call_id: &str,
    name: &str,
    title: &str,
    status: &str,
) {
    send(
        writer,
        &json!({
            "jsonrpc": "2.0",
            "method": "session/update",
            "params": {
                "sessionId": SESSION_ID,
                "update": {
                    "sessionUpdate": "tool_call",
                    "toolCallId": call_id,
                    "toolName": name,
                    "title": title,
                    "status": status
                }
            }
        }),
    )
    .await;
}

/// Emit a `tool_output` notification (incremental tool output).
pub(super) async fn tool_output<W: AsyncWrite + Unpin>(
    writer: &mut W,
    call_id: &str,
    output: &str,
) {
    send(
        writer,
        &json!({
            "jsonrpc": "2.0",
            "method": "session/update",
            "params": {
                "sessionId": SESSION_ID,
                "update": {
                    "sessionUpdate": "tool_output",
                    "toolCallId": call_id,
                    "output": output
                }
            }
        }),
    )
    .await;
}

/// Emit a `tool_end` notification (tool call finished).
pub(super) async fn tool_end<W: AsyncWrite + Unpin>(writer: &mut W, call_id: &str, status: &str) {
    send(
        writer,
        &json!({
            "jsonrpc": "2.0",
            "method": "session/update",
            "params": {
                "sessionId": SESSION_ID,
                "update": {
                    "sessionUpdate": "tool_end",
                    "toolCallId": call_id,
                    "status": status
                }
            }
        }),
    )
    .await;
}

/// Emit a `command_run` notification (agent wants to run a command).
pub(super) async fn command_run<W: AsyncWrite + Unpin>(
    writer: &mut W,
    call_id: &str,
    cwd: &str,
    cmd: &str,
) {
    send(
        writer,
        &json!({
            "jsonrpc": "2.0",
            "method": "session/update",
            "params": {
                "sessionId": SESSION_ID,
                "update": {
                    "sessionUpdate": "command_run",
                    "toolCallId": call_id,
                    "cwd": cwd,
                    "command": cmd
                }
            }
        }),
    )
    .await;
}
