use serde_json::{json, Value};
use tokio::io::{AsyncRead, AsyncWrite, BufReader};

use super::config::{config_options, DEFAULT_MODEL, MODEL_CONFIG_ID, SESSION_ID};
use super::framing::{read_frame, send};
use super::notifications::{command_run, tool_call, tool_end, tool_output, update_chunk};

/// Drive the mock ACP server over `reader` / `writer` until EOF or cancel.
pub async fn run_mock_loop<R, W>(reader: R, writer: W)
where
    R: AsyncRead + Unpin,
    W: AsyncWrite + Unpin,
{
    let mut reader = BufReader::new(reader);
    let mut writer = writer;
    let mut state = MockState::default();
    while let Some(body) = read_frame(&mut reader).await {
        let Ok(msg) = serde_json::from_str::<Value>(&body) else {
            continue;
        };
        if !handle_request(&msg, &mut reader, &mut writer, &mut state).await {
            break;
        }
    }
}

/// mock 会话的可变状态。
///
/// 真实 agent 的配置项是**会话级**的：`set_config_option` 改变它，后续 `session/new`
/// 之外的读取都反映新值。mock 保持同样语义，否则「切换后状态是否更新」测不出来。
#[derive(Debug)]
struct MockState {
    current_model: String,
    fast_mode: bool,
    /// 收到过的模型切换请求（按顺序）。端到端测试据此断言「客户端确实下发了」。
    model_switches: Vec<String>,
}

impl Default for MockState {
    fn default() -> Self {
        Self {
            current_model: DEFAULT_MODEL.to_string(),
            fast_mode: false,
            model_switches: Vec::new(),
        }
    }
}

/// Handle one client request. Returns `false` when the session should exit.
async fn handle_request<R, W>(
    msg: &Value,
    reader: &mut BufReader<R>,
    writer: &mut W,
    state: &mut MockState,
) -> bool
where
    R: AsyncRead + Unpin,
    W: AsyncWrite + Unpin,
{
    let method = msg.get("method").and_then(|m| m.as_str()).unwrap_or("");
    let id = msg.get("id").and_then(|i| i.as_i64()).unwrap_or(0);
    match method {
        "initialize" => {
            send(
                writer,
                &json!({
                    "jsonrpc": "2.0",
                    "id": id,
                    "result": {
                        "protocolVersion": 1,
                        "agentInfo": { "name": "mockAgent", "version": "0.1.0" },
                        "agentCapabilities": {
                            "promptCapabilities": { "image": false, "audio": false, "embeddedContext": false }
                        },
                        "authMethods": []
                    }
                }),
            )
            .await;
        }
        "session/new" => {
            send(
                writer,
                &json!({
                    "jsonrpc": "2.0",
                    "id": id,
                    "result": {
                        "sessionId": SESSION_ID,
                        "configOptions": config_options(&state.current_model, state.fast_mode)
                    }
                }),
            )
            .await;
        }
        // 模型切换与其它配置项走同一个协议方法。响应必须回**全量** configOptions
        // （协议强制），客户端据此整体替换本地状态。
        "session/set_config_option" => {
            let params = msg.get("params").cloned().unwrap_or_else(|| json!({}));
            let config_id = params
                .get("configId")
                .and_then(|v| v.as_str())
                .unwrap_or("");
            let value = params.get("value").cloned().unwrap_or(Value::Null);

            if config_id == MODEL_CONFIG_ID {
                if let Some(model) = value.as_str() {
                    state.current_model = model.to_string();
                    state.model_switches.push(model.to_string());
                }
            } else if config_id == "fast-mode" {
                if let Some(flag) = value.as_bool() {
                    state.fast_mode = flag;
                }
            }
            // 其余 select 项（context-size / reasoning-effort）mock 只回显，不改行为。

            send(
                writer,
                &json!({
                    "jsonrpc": "2.0",
                    "id": id,
                    "result": {
                        "configOptions": config_options(&state.current_model, state.fast_mode)
                    }
                }),
            )
            .await;
        }
        "session/prompt" => {
            // ── Simulated turn: 先输出意图 → 再执行工具 → 工具完成后输出文本 ──
            // 真实 agent 的流式语义：文本与工具调用按到达顺序穿插，每次工具调用
            // 前先输出意图（text_delta），工具执行完后再输出结果文本。

            // 1. Opening: announce the plan（先输出总体意图）
            update_chunk(
                writer,
                "Hi! Let me read a few key files and then make some changes.\n\n",
            )
            .await;

            // 2. 先输出意图：声明要读取 adapter.rs
            update_chunk(writer, "Let me read adapter.rs first.\n\n").await;

            // 3. 再执行工具：read_file
            tool_call(
                writer,
                "tc_1",
                "read_file",
                "src-tauri/src/agent/chat/adapter.rs",
                "running",
            )
            .await;
            tool_output(
                writer,
                "tc_1",
                "use async_trait::async_trait;\nuse tokio::sync::mpsc;\n\nuse crate::agent::chat::events::{SessionRequest, StreamEvent};\n// ... adapter implementation ...",
            )
            .await;
            tool_end(writer, "tc_1", "done").await;

            // 4. 工具完成后输出文本
            update_chunk(writer, "Read adapter.rs. Now I'll modify it.\n\n").await;

            // 5. 再执行下一个工具：edit_file（触发审批门）
            tool_call(
                writer,
                "tc_2",
                "edit_file",
                "src-tauri/src/agent/chat/adapter.rs",
                "running",
            )
            .await;

            // 5b. 审批门：请求修改权限（带 diff 预览）
            let diff_content = r#"@@ -15,7 +15,9 @@ use crate::agent::chat::events::{SessionRequest, StreamEvent};
 pub trait AgentAdapter: Send + Sync {
     /// Returns the agent kind this adapter handles.
     fn kind(&self) -> AgentKind;
-    /// Create a session bound to `ctx`.
+    /// Create a session bound to `ctx`. Spawns or connects internally.
+    /// Returns a boxed session that can be driven by the bridge.
     async fn create(&self, ctx: &AgentContext) -> Result<Box<dyn AgentSession>, AppError>;
+    /// Returns the capabilities declared by this agent.
+    fn capabilities(&self) -> Capabilities;
 }"#;

            send(
                writer,
                &json!({
                    "jsonrpc": "2.0",
                    "id": 100,
                    "method": "session/request_permission",
                    "params": {
                        "sessionId": SESSION_ID,
                        "toolCall": { "toolCallId": "tc_2", "toolName": "edit_file" },
                        "title": "src-tauri/src/agent/chat/adapter.rs",
                        "explanation": "mockAgent wants to edit adapter.rs: add a capabilities method to the AgentAdapter trait",
                        "diff": diff_content,
                        "options": [
                            { "optionId": "allow-once", "name": "Allow once", "kind": "allow_once" },
                            { "optionId": "reject-once", "name": "Reject", "kind": "reject_once" }
                        ]
                    }
                }),
            )
            .await;

            let mut approved = false;
            if let Some(resp) = read_frame(reader).await {
                if let Ok(v) = serde_json::from_str::<Value>(&resp) {
                    let outcome = v
                        .get("result")
                        .and_then(|r| r.get("outcome"))
                        .and_then(|o| o.as_str())
                        .unwrap_or("");
                    approved = outcome == "allow-once";
                }
            }

            if approved {
                tool_output(
                    writer,
                    "tc_2",
                    &format!(
                        "Successfully applied edit to src-tauri/src/agent/chat/adapter.rs\n\n{}",
                        diff_content
                    ),
                )
                .await;
                tool_end(writer, "tc_2", "done").await;
                // 6. 工具完成后输出文本：审批结果 + 下一条意图合并为一条 text_delta
                update_chunk(
                    writer,
                    "✅ Approved. The edit is applied to adapter.rs. Now let me run a command to verify the change.\n\n",
                )
                .await;
            } else {
                tool_output(writer, "tc_2", "Edit rejected by user").await;
                tool_end(writer, "tc_2", "failed").await;
                update_chunk(writer, "❌ Edit rejected, skipping this step.\n\n").await;
            }

            // 7. Command execution
            command_run(
                writer,
                "cmd_1",
                "/Users/tomgs/RustroverProjects/neeko",
                "cargo check --message-format=json",
            )
            .await;

            // 7b. 审批门：请求运行命令权限
            send(
                writer,
                &json!({
                    "jsonrpc": "2.0",
                    "id": 101,
                    "method": "session/request_permission",
                    "params": {
                        "sessionId": SESSION_ID,
                        "toolCall": { "toolCallId": "tc_3", "toolName": "run_command" },
                        "title": "cargo check",
                        "explanation": "mockAgent wants to run cargo check to verify compilation",
                        "options": [
                            { "optionId": "allow-once", "name": "Allow once", "kind": "allow_once" },
                            { "optionId": "reject-once", "name": "Reject", "kind": "reject_once" }
                        ]
                    }
                }),
            )
            .await;

            let mut cmd_approved = false;
            if let Some(resp) = read_frame(reader).await {
                if let Ok(v) = serde_json::from_str::<Value>(&resp) {
                    let outcome = v
                        .get("result")
                        .and_then(|r| r.get("outcome"))
                        .and_then(|o| o.as_str())
                        .unwrap_or("");
                    cmd_approved = outcome == "allow-once";
                }
            }

            if cmd_approved {
                // 命令执行结果走 tool_output/tool_end —— 前端以 Codex 风格终端块展示
                tool_output(
                    writer,
                    "cmd_1",
                    "Compiling neeko v1.0.6 (debug)\n   Finished `dev` profile [optimized] target(s) in 8.99s",
                )
                .await;
                tool_end(writer, "cmd_1", "done").await;
                // 8. 最终总结：编译结果 + 流程回顾合并为一条 text_delta
                update_chunk(
                    writer,
                    "✅ Compilation passed. This turn is complete! That was mockAgent's full simulated flow: file read, file edit (with diff approval), and command execution. Send another message to continue the conversation.\n\n",
                )
                .await;
            } else {
                tool_end(writer, "cmd_1", "failed").await;
                update_chunk(writer, "❌ Command execution rejected.\n\n").await;
            }

            // 9. Turn end
            send(
                writer,
                &json!({
                    "jsonrpc": "2.0",
                    "method": "session/update",
                    "params": {
                        "sessionId": SESSION_ID,
                        "update": {
                            "sessionUpdate": "turn_end",
                            "turnId": "t1",
                            "reason": { "kind": "completed" }
                        }
                    }
                }),
            )
            .await;
        }
        "session/cancel" => {
            send(writer, &json!({ "jsonrpc": "2.0", "id": id, "result": {} })).await;
            return false;
        }
        _ => {
            // Unknown method: respond with a JSON-RPC error so the client
            // does not hang waiting.
            send(
                writer,
                &json!({
                    "jsonrpc": "2.0",
                    "id": id,
                    "result": { "error": { "code": -32601, "message": format!("method not found: {method}") } }
                }),
            )
            .await;
        }
    }
    true
}
