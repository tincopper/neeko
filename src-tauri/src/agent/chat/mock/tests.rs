use serde_json::{json, Value};
use tokio::io::{AsyncWrite, AsyncWriteExt, BufReader};

use super::config::SESSION_ID;
use super::framing::read_frame;
use super::run_mock_loop;

/// Send one Content-Length framed JSON-RPC message from the client side.
async fn client_send<W: AsyncWrite + Unpin>(writer: &mut W, v: &Value) {
    let body = v.to_string();
    let frame = format!("Content-Length: {}\r\n\r\n{}", body.len(), body);
    writer
        .write_all(frame.as_bytes())
        .await
        .expect("write frame");
    writer.flush().await.expect("flush frame");
}

/// Normalize one `session/update` into a compact comparable string.
fn normalize(kind: &str, update: &Value) -> String {
    match kind {
        "agent_message_chunk" => {
            let text = update["content"]["text"]
                .as_str()
                .unwrap_or("")
                .trim()
                .to_string();
            format!("text:{text}")
        }
        "tool_call" => format!(
            "tool_call:{}:{}",
            update["toolName"].as_str().unwrap_or(""),
            update["toolCallId"].as_str().unwrap_or("")
        ),
        "tool_output" => format!(
            "tool_output:{}",
            update["toolCallId"].as_str().unwrap_or("")
        ),
        "tool_end" => format!(
            "tool_end:{}:{}",
            update["toolCallId"].as_str().unwrap_or(""),
            update["status"].as_str().unwrap_or("")
        ),
        "command_run" => {
            format!(
                "command_run:{}",
                update["toolCallId"].as_str().unwrap_or("")
            )
        }
        "turn_end" => format!(
            "turn_end:{}",
            update["reason"]["kind"].as_str().unwrap_or("")
        ),
        other => format!("{other}:{update}"),
    }
}

/// Drive the mock ACP server for one `session/prompt` turn, auto-approving
/// every `request_permission` request, and return the ordered normalized
/// `session/update` sequence.
async fn drive_mock_turn() -> Vec<String> {
    let (client, mock) = tokio::io::duplex(65536);
    let (mock_reader, mock_writer) = tokio::io::split(mock);
    tokio::spawn(run_mock_loop(mock_reader, mock_writer));
    let (client_reader, mut client_writer) = tokio::io::split(client);
    let mut reader = BufReader::new(client_reader);

    // Handshake: initialize → session/new → session/prompt.
    client_send(
        &mut client_writer,
        &json!({"jsonrpc":"2.0","id":1,"method":"initialize"}),
    )
    .await;
    assert!(read_frame(&mut reader).await.is_some(), "initialize resp");
    client_send(
        &mut client_writer,
        &json!({"jsonrpc":"2.0","id":2,"method":"session/new"}),
    )
    .await;
    assert!(read_frame(&mut reader).await.is_some(), "session/new resp");
    client_send(
        &mut client_writer,
        &json!({
            "jsonrpc":"2.0","id":3,"method":"session/prompt",
            "params":{"sessionId":SESSION_ID,"prompt":[{"type":"text","text":"hi"}]}
        }),
    )
    .await;

    let mut updates = Vec::new();
    while let Some(body) = read_frame(&mut reader).await {
        let v: Value = serde_json::from_str(&body).expect("json frame");
        if let Some(method) = v.get("method").and_then(|m| m.as_str()) {
            match method {
                "session/request_permission" => {
                    let id = v.get("id").and_then(|i| i.as_i64()).unwrap_or(0);
                    let call_id = v["params"]["toolCall"]["toolCallId"]
                        .as_str()
                        .unwrap_or("")
                        .to_string();
                    client_send(
                        &mut client_writer,
                        &json!({"jsonrpc":"2.0","id":id,"result":{"outcome":"allow-once"}}),
                    )
                    .await;
                    updates.push(format!("permission:{call_id}"));
                }
                "session/update" => {
                    let update = &v["params"]["update"];
                    let kind = update["sessionUpdate"].as_str().unwrap_or("").to_string();
                    let normalized = normalize(&kind, update);
                    let is_turn_end = kind == "turn_end";
                    updates.push(normalized);
                    if is_turn_end {
                        break;
                    }
                }
                _ => {}
            }
        }
    }
    updates
}

/// 回归测试：mockAgent 的输出流程必须遵循「先输出意图 → 再执行工具 → 工具
/// 完成后输出文本 → 执行命令 → 最终总结」的流式顺序（对齐前端 mock 参考实现）。
///
/// 期望序列（每条会话更新一条，审批门省略在 tool_output 之前的 request_permission）：
/// 1. text: Hi! Let me read a few key files...
/// 2. text: Let me read adapter.rs first.        ← 先输出意图
/// 3. tool_call → tool_output → tool_end (read_file)
/// 4. text: Read adapter.rs. Now I'll modify it.  ← 工具完成后输出文本
/// 5. tool_call → tool_output → tool_end (edit_file)
/// 6. text: ✅ Approved. The edit is applied to adapter.rs...
/// 7. command_run → tool_output → tool_end
/// 8. text: ✅ Compilation passed...
#[tokio::test]
async fn mock_output_flow_matches_expected_sequence() {
    let updates = drive_mock_turn().await;
    let expected = vec![
        "text:Hi! Let me read a few key files and then make some changes.".to_string(),
        "text:Let me read adapter.rs first.".to_string(),
        "tool_call:read_file:tc_1".to_string(),
        "tool_output:tc_1".to_string(),
        "tool_end:tc_1:done".to_string(),
        "text:Read adapter.rs. Now I'll modify it.".to_string(),
        "tool_call:edit_file:tc_2".to_string(),
        "permission:tc_2".to_string(),
        "tool_output:tc_2".to_string(),
        "tool_end:tc_2:done".to_string(),
        "text:✅ Approved. The edit is applied to adapter.rs. Now let me run a command to verify the change."
            .to_string(),
        "command_run:cmd_1".to_string(),
        "permission:tc_3".to_string(),
        "tool_output:cmd_1".to_string(),
        "tool_end:cmd_1:done".to_string(),
        "text:✅ Compilation passed. This turn is complete! That was mockAgent's full simulated flow: file read, file edit (with diff approval), and command execution. Send another message to continue the conversation."
            .to_string(),
        "turn_end:completed".to_string(),
    ];
    assert_eq!(updates, expected);
}
