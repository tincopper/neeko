use std::collections::HashMap;
use std::sync::Mutex;

use crate::agent::chat::adapter::acp_config;
use crate::agent::chat::adapter::AgentAdapter;
use crate::agent::chat::adapter::AgentContext;
use crate::agent::chat::events::{SessionRequest, StreamEvent, Usage};
use crate::common::agent::chat_launch::WireFormat;

use super::adapter::AcpAdapter;
use super::framing::{encode_frame, try_decode_frame};
use super::session::handle_inbound;
use super::translate::{request_to_jsonrpc, translate_notification, translate_permission_request};

// ── 端到端：mockAgent 走真实 ACP 路径（AC5）────────────────────────────

fn e2e_ctx(model_id: Option<&str>) -> AgentContext {
    AgentContext {
        agent_id: "mockAgent".into(),
        session_id: "ac_e2e".into(),
        cwd: "/tmp/demo".into(),
        workspace: crate::common::git::WorkspaceSession::main("demo"),
        project_name: "demo".into(),
        env: "local".into(),
        skills: vec![],
        files: vec![],
        mode: "auto".into(),
        prompt: String::new(),
        model_id: model_id.map(str::to_string),
        ephemeral: false,
    }
}

/// 等待某个事件，最多 `timeout`。
///
/// 被测代码有缺陷时（例如切换请求根本没发出），等 `ConfigOptionUpdate` 会永远
/// 挂着 —— 那会让 `cargo test` 挂死而不是失败，比不测还糟。这里统一加超时，
/// 让缺陷表现为 panic。
async fn next_event_within(
    session: &mut Box<dyn crate::agent::chat::adapter::AgentSession>,
    budget: std::time::Duration,
) -> Option<Result<StreamEvent, crate::common::error::AppError>> {
    // 超时 → `None`，与「流结束」同形；调用方把 `None` 当失败即可。
    // @wall-clock-ok 测试助手：有界读取事件（超时 → None，调用方当失败）
    tokio::time::timeout(budget, session.next())
        .await
        .ok()
        .flatten()
}

/// 从事件流里取出**第一个** `SessionStart` 的 configOptions。
async fn collect_session_config(
    session: &mut Box<dyn crate::agent::chat::adapter::AgentSession>,
) -> Vec<acp_config::SessionConfigOption> {
    // SessionStart / ContextInit 是握手后立即由适配器发出的（生命周期契约），
    // 所以前几个事件里必定出现，不需要等 agent 自己输出。
    for _ in 0..4 {
        match next_event_within(session, std::time::Duration::from_secs(5)).await {
            Some(Ok(StreamEvent::SessionStart { config_options, .. })) => {
                return config_options;
            }
            Some(Ok(_)) => continue,
            other => panic!("unexpected event before SessionStart: {other:?}"),
        }
    }
    panic!("SessionStart with configOptions not observed");
}

/// 普通 chat 的 `resume_id` 仍为 None；ephemeral（翻译回退）暴露 native id，
/// session_once 据此登记静音（R5）。
#[tokio::test]
async fn ephemeral_acp_session_exposes_native_id_while_normal_chat_stays_none() {
    let adapter = AcpAdapter::mock();
    let normal = adapter
        .create(&e2e_ctx(None))
        .await
        .expect("create normal session");
    assert_eq!(normal.resume_id(), None, "普通 chat 行为不得改变");

    let mut ephemeral_ctx = e2e_ctx(None);
    ephemeral_ctx.ephemeral = true;
    let ephemeral = adapter
        .create(&ephemeral_ctx)
        .await
        .expect("create ephemeral session");
    assert_eq!(
        ephemeral.resume_id().as_deref(),
        Some("mock-s1"),
        "ephemeral 会话必须暴露 native id 供静音登记"
    );
}

/// **AC5 端到端**：mockAgent 的模型列表来自会话 `configOptions`，且用户选择
/// 会真的作为 `session/set_config_option` 下发并改变会话状态。
///
/// 这条走的是生产的 `AcpAdapter::create_with_io`，不是纯函数：
/// 进程内 duplex 管道 → 真实握手（initialize / session/new）→ 真实请求通道。
///
/// mock 的模型项 `id` **故意不叫 `"model"`**，因此这条同时钉住「按 `category`
/// 定位而不是按 `id`」—— 退回按 `id` 查找会立刻失败。
#[tokio::test]
async fn mock_agent_exposes_models_and_applies_switches_end_to_end() {
    // 1. 无初始模型：拿到的列表来自 session/new 的 configOptions
    let adapter = AcpAdapter::mock();
    let mut session = adapter
        .create(&e2e_ctx(None))
        .await
        .expect("create session");
    let configs = collect_session_config(&mut session).await;

    let models = acp_config::models_from_config(&configs);
    assert_eq!(
        models.iter().map(|m| m.id.as_str()).collect::<Vec<_>>(),
        vec!["mock-fast", "mock-thorough"],
        "model list must come from the session configOptions"
    );
    assert_eq!(
        acp_config::current_model_from_config(&configs).as_deref(),
        Some("mock-fast"),
        "initial model comes from the agent"
    );

    // 2. 应用切换：Turn 带 model_id → 适配器应先发 set_config_option
    session
        .send(SessionRequest::Turn {
            prompt: "hello".into(),
            model_id: Some("mock-thorough".into()),
        })
        .await
        .expect("send turn");

    // 3. 权威状态由 agent 回推（set_config_option 响应 → ConfigOptionUpdate）
    let mut switched_to = None;
    for _ in 0..12 {
        match next_event_within(&mut session, std::time::Duration::from_secs(5)).await {
            Some(Ok(StreamEvent::ConfigOptionUpdate { config_options, .. })) => {
                switched_to = acp_config::current_model_from_config(&config_options);
                break;
            }
            Some(Ok(_)) => continue,
            other => panic!("unexpected event while awaiting config update: {other:?}"),
        }
    }
    assert_eq!(
        switched_to.as_deref(),
        Some("mock-thorough"),
        "agent must confirm the switch back to the client"
    );

    session.cancel().await;
}

/// 新会话首轮就带 `model_id` 时，必须在**首轮 prompt 之前**切模型。
///
/// 这是最容易被漏掉的一条路径：`build_context` 把 model_id 放进了 ctx，但握手后
/// 直接发 prompt 的话，用户在打开 Chat 时选的模型不生效 —— 要等第二轮才切。
#[tokio::test]
async fn create_swithces_model_before_the_first_prompt() {
    let adapter = AcpAdapter::mock();
    let mut session = adapter
        .create(&e2e_ctx(Some("mock-thorough")))
        .await
        .expect("create session");

    // SessionStart 携带的 configOptions 是**握手时**解析出来的快照（还是初始值），
    // 但 agent 侧已经收到切换请求，随后的 ConfigOptionUpdate 会反映新值。
    let _ = collect_session_config(&mut session).await;

    let mut observed = None;
    for _ in 0..12 {
        match next_event_within(&mut session, std::time::Duration::from_secs(5)).await {
            Some(Ok(StreamEvent::ConfigOptionUpdate { config_options, .. })) => {
                observed = acp_config::current_model_from_config(&config_options);
                break;
            }
            Some(Ok(_)) => continue,
            other => panic!("unexpected event: {other:?}"),
        }
    }
    assert_eq!(
        observed.as_deref(),
        Some("mock-thorough"),
        "model chosen when opening a chat must take effect before the first prompt"
    );

    session.cancel().await;
}

#[test]
fn frame_roundtrip_content_length() {
    let body = r#"{"jsonrpc":"2.0","id":1,"method":"initialize"}"#;
    let frame = encode_frame(body, WireFormat::ContentLength);
    let (decoded, consumed) = try_decode_frame(&frame, WireFormat::ContentLength).expect("decode");
    assert_eq!(decoded, body);
    assert_eq!(consumed, frame.len());
}

#[test]
fn frame_requires_more_bytes_content_length() {
    let body = r#"{"jsonrpc":"2.0","id":1}"#;
    let frame = encode_frame(body, WireFormat::ContentLength);
    assert!(try_decode_frame(&frame[..frame.len() - 5], WireFormat::ContentLength).is_none());
}

#[test]
fn frame_roundtrip_ndjson() {
    let body = r#"{"jsonrpc":"2.0","id":1,"method":"initialize"}"#;
    let frame = encode_frame(body, WireFormat::Ndjson);
    let (decoded, consumed) = try_decode_frame(&frame, WireFormat::Ndjson).expect("decode");
    assert_eq!(decoded, body);
    assert_eq!(consumed, frame.len());
}

#[test]
fn ndjson_skips_empty_lines() {
    let body = "\n\n{\"jsonrpc\":\"2.0\",\"id\":1}\n";
    let (decoded, _) = try_decode_frame(body.as_bytes(), WireFormat::Ndjson).expect("decode");
    assert_eq!(decoded, r#"{"jsonrpc":"2.0","id":1}"#);
}

#[test]
fn text_chunk_notification() {
    let params = serde_json::json!({
        "sessionId": "s1",
        "update": {
            "sessionUpdate": "agent_message_chunk",
            "content": { "type": "text", "text": "hello" }
        }
    });
    let ev = translate_notification("s1", &params, None).expect("event");
    assert_eq!(
        ev,
        StreamEvent::TextDelta {
            session_id: "s1".into(),
            delta: "hello".into()
        }
    );
}

#[test]
fn non_text_chunk_ignored() {
    let params = serde_json::json!({
        "sessionId": "s1",
        "update": {
            "sessionUpdate": "agent_message_chunk",
            "content": { "type": "image", "image": "base64..." }
        }
    });
    assert!(translate_notification("s1", &params, None).is_none());
}

// ── usage_update（RFDS session-usage，Completed 2026-06-05）────────────

/// 全量映射：used/size → context_tokens/context_limit，model 由调用点注入。
/// ACP 无 cache 计数字段（拆分在 draft RFD `end-turn-token-usage`），
/// cache 字段必须为 `None` —— 前端命中率行据此降级，禁止假数据。
#[test]
fn usage_update_maps_used_and_size_into_meta() {
    let params = serde_json::json!({
        "sessionId": "s1",
        "update": { "sessionUpdate": "usage_update", "used": 53000, "size": 200000 }
    });
    let ev = translate_notification("s1", &params, Some("claude-sonnet")).expect("event");
    assert_eq!(
        ev,
        StreamEvent::Meta {
            session_id: "s1".into(),
            model: Some("claude-sonnet".into()),
            usage: Some(Usage {
                input_tokens: None,
                output_tokens: None,
                context_tokens: Some(53_000),
                context_limit: Some(200_000),
                cache_read_tokens: None,
                cache_write_tokens: None,
            }),
        }
    );
}

/// `used`/`size` 均 required：缺任一 → 整条忽略（与其它分支容错一致）。
#[test]
fn usage_update_without_size_is_ignored() {
    let params = serde_json::json!({
        "sessionId": "s1",
        "update": { "sessionUpdate": "usage_update", "used": 53000 }
    });
    assert!(translate_notification("s1", &params, Some("m")).is_none());
}

#[test]
fn usage_update_without_used_is_ignored() {
    let params = serde_json::json!({
        "sessionId": "s1",
        "update": { "sessionUpdate": "usage_update", "size": 200000 }
    });
    assert!(translate_notification("s1", &params, Some("m")).is_none());
}

/// JSON number 可能由浮点类型产生：`as_u64` 对 `53000.0` 直接失败会静默
/// 丢掉整条更新，必须回退 `as_f64` 截断。
#[test]
fn usage_update_tolerates_float_counts() {
    let params = serde_json::json!({
        "sessionId": "s1",
        "update": { "sessionUpdate": "usage_update", "used": 53000.0, "size": 200000.0 }
    });
    let ev = translate_notification("s1", &params, None).expect("event");
    match ev {
        StreamEvent::Meta {
            usage: Some(usage), ..
        } => {
            assert_eq!(usage.context_tokens, Some(53_000));
            assert_eq!(usage.context_limit, Some(200_000));
        }
        other => panic!("expected Meta with usage, got {other:?}"),
    }
}

/// 会话当前模型未知 → Meta.model 为 None（model 是展示字段，不阻塞计量器）。
#[test]
fn usage_update_without_model_yields_meta_without_model() {
    let params = serde_json::json!({
        "sessionId": "s1",
        "update": { "sessionUpdate": "usage_update", "used": 1, "size": 2 }
    });
    let ev = translate_notification("s1", &params, None).expect("event");
    match ev {
        StreamEvent::Meta { model, usage, .. } => {
            assert_eq!(model, None);
            assert_eq!(usage.expect("usage").context_tokens, Some(1));
        }
        other => panic!("expected Meta, got {other:?}"),
    }
}

/// 负数不是合法 token 计数：饱和转换会把 `-1.0 as u64` 静默变 0，必须拒绝。
/// （NaN/无穷在 serde_json 的 Number 里无法构造，同一条防线对它们只是防御。）
#[test]
fn usage_update_rejects_negative_counts() {
    let params = serde_json::json!({
        "sessionId": "s1",
        "update": { "sessionUpdate": "usage_update", "used": -1.0, "size": 200000 }
    });
    assert!(translate_notification("s1", &params, None).is_none());
}

#[test]
fn permission_request_records_call_id() {
    let pending = Mutex::new(HashMap::new());
    let params = serde_json::json!({
        "sessionId": "s1",
        "toolCall": { "toolCallId": "c2", "toolName": "edit_file" },
        "title": "edit adapter.rs",
        "explanation": "ok?"
    });
    let ev = translate_permission_request("s1", 7, &params, &pending).expect("event");
    match ev {
        StreamEvent::RequestApproval { call_id, tool, .. } => {
            assert_eq!(call_id, "c2");
            assert_eq!(tool, "edit_file");
            assert_eq!(pending.lock().expect("lock").get("c2"), Some(&7));
        }
        other => panic!("expected RequestApproval, got {other:?}"),
    }
}

/// 响应同时带 `configOptions` 与 `stopReason` 时**两个事件都要发出**。
///
/// 返回 `Option` 的实现只能二选一：丢 `TurnEnd` → 回合永不结束（UI 卡在
/// 「思考中」）；丢 `ConfigOptionUpdate` → 前端配置与 agent 分叉。
#[test]
fn inbound_response_with_both_config_and_stop_reason_emits_both_events() {
    let pending = Mutex::new(HashMap::new());
    let configs = acp_config::ConfigOptionsState::default();
    let body = serde_json::json!({
        "jsonrpc": "2.0",
        "id": 99,
        "result": {
            "stopReason": "end_turn",
            "configOptions": [{
                "id": "model",
                "name": "Model",
                "category": "model",
                "type": "select",
                "currentValue": "claude-sonnet",
                "options": []
            }]
        }
    })
    .to_string();

    let events = handle_inbound(&body, "s1", &pending, &configs);

    assert_eq!(
        events.len(),
        2,
        "expected both TurnEnd and ConfigOptionUpdate"
    );
    assert!(matches!(events[0], StreamEvent::TurnEnd { .. }));
    assert!(matches!(events[1], StreamEvent::ConfigOptionUpdate { .. }));
    // 状态同步是副作用，与事件是否发出无关：已经切到 claude-sonnet 了，
    // 再要求切到同一个值应当被识别为 AlreadySet。
    assert_eq!(
        configs.switch_model_frames(1, "s1", "claude-sonnet"),
        acp_config::ModelSwitch::AlreadySet
    );
}

/// 只有 configOptions（set_config_option 的响应）→ 只发一个事件。
#[test]
fn inbound_config_option_response_emits_only_the_update() {
    let pending = Mutex::new(HashMap::new());
    let configs = acp_config::ConfigOptionsState::default();
    let body = serde_json::json!({
        "jsonrpc": "2.0",
        "id": 100,
        "result": {
            "configOptions": [{
                "id": "model",
                "name": "Model",
                "category": "model",
                "type": "select",
                "currentValue": "gpt-5",
                "options": []
            }]
        }
    })
    .to_string();

    let events = handle_inbound(&body, "s1", &pending, &configs);
    assert_eq!(events.len(), 1);
    assert!(matches!(events[0], StreamEvent::ConfigOptionUpdate { .. }));
}

#[test]
fn approve_replies_to_recorded_id() {
    let pending = Mutex::new(HashMap::from([("c2".to_string(), 7i64)]));
    let frames = request_to_jsonrpc(
        "s1",
        &SessionRequest::Approve {
            call_id: "c2".into(),
            allow: true,
        },
        &pending,
        WireFormat::ContentLength,
        &acp_config::ConfigOptionsState::default(),
    );
    let msg = frames.into_iter().next().expect("message");
    assert_eq!(msg.get("id").and_then(|v| v.as_i64()), Some(7));
    assert_eq!(
        msg.get("result")
            .and_then(|r| r.get("outcome"))
            .and_then(|v| v.as_str()),
        Some("allow-once")
    );
}

#[test]
fn cancel_is_a_request_content_length() {
    let pending = Mutex::new(HashMap::new());
    let frames = request_to_jsonrpc(
        "s1",
        &SessionRequest::Cancel,
        &pending,
        WireFormat::ContentLength,
        &acp_config::ConfigOptionsState::default(),
    );
    let msg = frames.into_iter().next().expect("message");
    assert_eq!(
        msg.get("method").and_then(|v| v.as_str()),
        Some("session/cancel")
    );
    assert!(msg.get("id").is_some());
}

/// 构造一份带模型项的会话配置状态。
///
/// `id` 故意**不叫** `"model"` —— 规范说 `category` 才是语义判据，`id` 只是
/// 一个标识。写请求必须从这个状态里取真实 `configId`，不能用字面量。
fn configs_with_model(id: &str, current: &str) -> acp_config::ConfigOptionsState {
    acp_config::ConfigOptionsState::new(vec![acp_config::SessionConfigOption {
        id: id.into(),
        name: "Model".into(),
        description: None,
        category: Some(acp_config::CATEGORY_MODEL.into()),
        kind: Some("select".into()),
        current_value: Some(acp_config::SessionConfigValue::Text(current.into())),
        options: Some(acp_config::SessionConfigSelectOptions::Ungrouped(vec![
            acp_config::SessionConfigSelectOption {
                group: None,
                value: current.into(),
                name: current.into(),
                description: None,
            },
            acp_config::SessionConfigSelectOption {
                group: None,
                value: "claude-sonnet".into(),
                name: "Claude Sonnet".into(),
                description: None,
            },
        ])),
        _meta: None,
    }])
}

/// AC5 的核心断言：带 model 的 Turn 必须**先**发 set_config_option，**再**发 prompt。
///
/// ACP 的模型选择是会话级的，不是 prompt 参数。顺序反了模型就不生效 ——
/// 这正是「显示了但不起作用」的成因。
///
/// 同时锁住另一件事：`configId` 来自会话状态里的模型项，而不是字面量 `"model"`。
/// 一个 `category: "model"` 但 `id` 为其他值的 agent 正是靠这条才不会「列得出、
/// 切不动」。
#[test]
fn turn_with_model_sets_config_before_prompt() {
    let pending = Mutex::new(HashMap::new());
    let configs = configs_with_model("primary-model-selector", "gpt-5");
    let frames = request_to_jsonrpc(
        "s1",
        &SessionRequest::Turn {
            prompt: "hello".into(),
            model_id: Some("claude-sonnet".into()),
        },
        &pending,
        WireFormat::ContentLength,
        &configs,
    );

    assert_eq!(frames.len(), 2, "expected set_config_option + prompt");
    assert_eq!(frames[0]["method"], "session/set_config_option");
    // 真实 configId，不是字面量 "model"
    assert_eq!(frames[0]["params"]["configId"], "primary-model-selector");
    assert_eq!(frames[0]["params"]["value"], "claude-sonnet");
    assert_eq!(frames[1]["method"], "session/prompt");
    assert_eq!(frames[1]["params"]["prompt"][0]["text"], "hello");
}

/// 没指定模型时不发无意义的配置切换（少一次往返）。
#[test]
fn turn_without_model_sends_only_prompt() {
    let pending = Mutex::new(HashMap::new());
    let frames = request_to_jsonrpc(
        "s1",
        &SessionRequest::Turn {
            prompt: "hi".into(),
            model_id: None,
        },
        &pending,
        WireFormat::ContentLength,
        &configs_with_model("model", "a"),
    );
    assert_eq!(frames.len(), 1);
    assert_eq!(frames[0]["method"], "session/prompt");
}

/// 目标模型已经是当前模型 → 不重发配置帧。
///
/// 冗余的 set 并非无害：agent 可能把它当成一次真实变更去重建内部状态。
#[test]
fn turn_with_same_model_sends_only_prompt() {
    let pending = Mutex::new(HashMap::new());
    let configs = configs_with_model("model", "claude-sonnet");
    let frames = request_to_jsonrpc(
        "s1",
        &SessionRequest::Turn {
            prompt: "hi".into(),
            model_id: Some("claude-sonnet".into()),
        },
        &pending,
        WireFormat::ContentLength,
        &configs,
    );
    assert_eq!(frames.len(), 1);
    assert_eq!(frames[0]["method"], "session/prompt");
}

/// agent 不支持模型选择（没有模型项）→ 静默降级为只发 prompt，不报错。
#[test]
fn turn_with_model_but_no_model_option_sends_only_prompt() {
    let pending = Mutex::new(HashMap::new());
    let frames = request_to_jsonrpc(
        "s1",
        &SessionRequest::Turn {
            prompt: "hi".into(),
            model_id: Some("x".into()),
        },
        &pending,
        WireFormat::ContentLength,
        &acp_config::ConfigOptionsState::default(),
    );
    assert_eq!(frames.len(), 1);
    assert_eq!(frames[0]["method"], "session/prompt");
}

/// model_config 控件走独立变体，但发出的是同一个协议方法。
#[test]
fn set_config_option_sends_single_frame() {
    let pending = Mutex::new(HashMap::new());
    let frames = request_to_jsonrpc(
        "s1",
        &SessionRequest::SetConfigOption {
            config_id: "fast_mode".into(),
            value: acp_config::SessionConfigValue::Flag(true),
        },
        &pending,
        WireFormat::ContentLength,
        &acp_config::ConfigOptionsState::default(),
    );
    assert_eq!(frames.len(), 1);
    assert_eq!(frames[0]["method"], "session/set_config_option");
    assert_eq!(frames[0]["params"]["type"], "boolean");
    assert_eq!(frames[0]["params"]["value"], true);
}

#[test]
fn cancel_is_a_request_ndjson() {
    let pending = Mutex::new(HashMap::new());
    let frames = request_to_jsonrpc(
        "s1",
        &SessionRequest::Cancel,
        &pending,
        WireFormat::Ndjson,
        &acp_config::ConfigOptionsState::default(),
    );
    let msg = frames.into_iter().next().expect("message");
    assert_eq!(
        msg.get("method").and_then(|v| v.as_str()),
        Some("session/close")
    );
    assert!(msg.get("id").is_some());
}

/// **静态护栏**：adapter 不得按可执行文件名推断帧格式。
///
/// 那条推断曾让「把 opencode 改名 / 包一层 wrapper」静默换错协议，
/// 且没有任何报错 —— 用户只看到握手永远无响应。
///
/// 变异验证：把 `if cmd[0].contains("opencode") { Ndjson }` 加回 `new` → 红。
#[test]
fn adapter_never_guesses_the_wire_format_from_the_program_name() {
    let src = std::fs::read_to_string(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/src/agent/chat/adapter/acp/adapter.rs"
    ))
    .expect("read acp/adapter.rs");
    let production = src.split("#[cfg(test)]").next().expect("production");

    // 只看代码行：注释里说明这段历史是合法的。
    let code: String = production
        .lines()
        .filter(|l| !l.trim_start().starts_with("//"))
        .collect::<Vec<_>>()
        .join("\n");
    assert!(
        !code.contains("contains(\"opencode\")"),
        "帧格式必须来自配置，不能按命令名推断"
    );
    assert!(!code.contains("contains(\"kilo\")"), "同上");
}

/// 显式传入的帧格式生效：`Some(Ndjson)` 与前缀无关。
#[test]
fn explicit_wire_format_is_used_regardless_of_the_program_name() {
    let ndjson = AcpAdapter::new(
        vec!["totally-custom-name".into(), "acp".into()],
        Default::default(),
        Some(WireFormat::Ndjson),
    );
    // `Ndjson` → `try_decode_frame` 走换行分隔；用一行 JSON 验证能解出。
    assert!(ndjson.uses_ndjson_for_tests());
}
