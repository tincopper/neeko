use super::super::config::MODEL_CONFIG_ID;
use super::projection::meta_from_stats;
use super::state::PiSession;
// 进程层的位置：`process` 是 `pi_rpc` 的私有子模块，`tests` 是它的后代所以可见。
use super::super::process::{KillProbe, PiRpcProcess};
use crate::agent::chat::adapter::session_config::{
    find_by_category, SessionConfigValue, CATEGORY_MODEL, CATEGORY_THOUGHT_LEVEL,
};
use crate::agent::chat::adapter::{AgentContext, AgentSession};
use crate::agent::chat::capabilities::ChatCapabilities;
use crate::agent::chat::events::{SessionRequest, StreamEvent, TurnEndReason};
use serde_json::{json, Value};
use std::time::Duration;

/// 假 pi：从 `stdin` 读命令，按 `type` 回对应响应。
///
/// 这样 `start_with` 的**真实握手路径**（三次 request/response 配对）
/// 会被完整执行 —— 而不是在测试里复制一遍它的逻辑。
/// 测试复制实现的话，实现被改坏时测试仍绿（本项目已踩过这个坑）。
fn fake_pi() -> (PiRpcProcess, tokio::task::JoinHandle<()>) {
    fake_pi_with_events(vec![])
}

/// 假 pi，握手后额外推送一组事件（无 id，即 pi 的「事件」通道）。
fn fake_pi_with_events(events: Vec<Value>) -> (PiRpcProcess, tokio::task::JoinHandle<()>) {
    let (proc, handle, _cmds) = fake_pi_recording(events);
    (proc, handle)
}

/// 假 pi 对 `get_session_stats` 的回法：`Full` 回满额数据，`Failure` 模拟
/// 旧版 pi 无此命令（`success: false`），`Silent` 模拟更恶劣的旧版——
/// 对未知命令**连错误信封都不回**（请求只能等超时）。
#[derive(Clone, Copy)]
enum StatsReply {
    Full,
    Failure,
    Silent,
}

/// 同上，额外回传「pi 收到的命令」，供回写断言（如 `extension_ui_response`）。
fn fake_pi_recording(
    events: Vec<Value>,
) -> (
    PiRpcProcess,
    tokio::task::JoinHandle<()>,
    tokio::sync::mpsc::UnboundedReceiver<Value>,
) {
    fake_pi_replying(events, StatsReply::Full)
}

fn fake_pi_replying(
    events: Vec<Value>,
    stats: StatsReply,
) -> (
    PiRpcProcess,
    tokio::task::JoinHandle<()>,
    tokio::sync::mpsc::UnboundedReceiver<Value>,
) {
    // 两条单向管道：session → pi（命令）与 pi → session（响应）。
    let (session_in, pi_in) = tokio::io::duplex(64 * 1024);
    let (pi_out, session_out) = tokio::io::duplex(64 * 1024);

    let (cmd_tx, cmd_rx) = tokio::sync::mpsc::unbounded_channel();
    let handle = tokio::spawn(async move {
        use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
        let mut write_half = pi_out;
        let mut lines = BufReader::new(pi_in).lines();
        let mut handshakes = 0usize;
        while let Ok(Some(line)) = lines.next_line().await {
            let Ok(cmd) = serde_json::from_str::<Value>(&line) else {
                continue;
            };
            let _ = cmd_tx.send(cmd.clone());
            let id = cmd.get("id").cloned().unwrap_or(Value::Null);
            let kind = command_type(&cmd).unwrap_or("");
            let data = match kind {
                "get_available_models" => json!({"models": [
                    {"id": "auto/deepseek-v4.1-flash", "name": "DV4", "provider": "magpie"},
                    {"id": "deepseek-flash", "name": "DF", "provider": "deepseek"}
                ]}),
                "get_available_thinking_levels" => json!({"levels": ["low", "high", "max"]}),
                "get_state" => json!({
                    "model": {"id": "auto/deepseek-v4.1-flash"},
                    "thinkingLevel": "high",
                    "sessionId": "01a15cec-9454-7596-9016-6069189d7d4e"
                }),
                // pi docs rpc-commands.md §get_session_stats 的实测形状。
                "get_session_stats" => json!({
                    "tokens": {"input": 1234, "output": 567,
                               "cacheRead": 197_400, "cacheWrite": 1_200,
                               "total": 199_201},
                    "contextUsage": {"tokens": 205_000, "contextWindow": 1_000_000,
                                      "percent": 20.5}
                }),
                _ => json!({}),
            };
            // Silent 模拟对未知命令完全不回应的旧版 pi（拉取只能等超时）。
            if kind == "get_session_stats" && matches!(stats, StatsReply::Silent) {
                continue;
            }
            // Failure 模拟旧版 pi：命令不存在（错误在响应信封，不在 data）。
            let resp = if kind == "get_session_stats" && matches!(stats, StatsReply::Failure) {
                json!({"type": "response", "id": id, "command": kind,
                           "success": false, "error": "unknown command"})
            } else {
                json!({"type": "response", "id": id, "command": kind,
                           "success": true, "data": data})
            };
            if write_half
                .write_all(format!("{resp}\n").as_bytes())
                .await
                .is_err()
            {
                break;
            }
            let _ = write_half.flush().await;

            // 握手（models / thinking_levels / state）完成后，把预置的
            // pi **事件**推进同一通道 —— 与真实协议一致（事件无 id）。
            handshakes += 1;
            if handshakes == 3 {
                for ev in &events {
                    let _ = write_half.write_all(format!("{ev}\n").as_bytes()).await;
                }
                let _ = write_half.flush().await;
            }
        }
    });

    let proc = PiRpcProcess::from_split(session_out, session_in);
    (proc, handle, cmd_rx)
}

/// 假 pi：握手第一枪就失败（模拟 `pi --session <不存在>` → 立即 exit 1）。
///
/// 真实形态：stdout **一条响应都没有**，原因只写在 stderr。
///
/// 返回的 `release` 只是为了让测试**确定**：测试先等 stderr 落进有界尾部，
/// 再放行错误响应 —— 否则「stderr 读线程 vs stdout 错误响应」两条异步路径
/// 存在竞态，断言会时绿时红。
fn fake_pi_failing_handshake(
    stderr_text: &str,
) -> (PiRpcProcess, tokio::sync::oneshot::Sender<()>) {
    // 一次性探针：不为「是否被回收」断言的用例不需要它，但夹具要保持单一路径。
    fake_pi_failing_handshake_probed(stderr_text, &KillProbe::new())
}

/// 同上，但注入 kill 探针 —— 用来断言「握手失败后 spawn 的进程被回收」。
fn fake_pi_failing_handshake_probed(
    stderr_text: &str,
    probe: &KillProbe,
) -> (PiRpcProcess, tokio::sync::oneshot::Sender<()>) {
    let (session_in, pi_in) = tokio::io::duplex(64 * 1024);
    let (pi_out, session_out) = tokio::io::duplex(64 * 1024);
    let (mut err_out, err_in) = tokio::io::duplex(4 * 1024);
    let (release_tx, release_rx) = tokio::sync::oneshot::channel();
    let stderr_text = stderr_text.to_string();

    tokio::spawn(async move {
        use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
        let _ = err_out
            .write_all(format!("{stderr_text}\n").as_bytes())
            .await;
        let _ = release_rx.await;

        let mut write_half = pi_out;
        let mut lines = BufReader::new(pi_in).lines();
        if let Ok(Some(line)) = lines.next_line().await {
            if let Ok(cmd) = serde_json::from_str::<Value>(&line) {
                let id = cmd.get("id").cloned().unwrap_or(Value::Null);
                let resp = json!({"type": "response", "id": id,
                                    "success": false, "error": "unknown command"});
                let _ = write_half.write_all(format!("{resp}\n").as_bytes()).await;
                let _ = write_half.flush().await;
            }
        }
    });

    let proc =
        PiRpcProcess::from_split_with_hooks(session_out, session_in, Some(err_in), probe.kill_fn());
    (proc, release_tx)
}

/// 测试用的能力快照（与 `PiRpcAdapter::chat_capabilities` 一致）。
fn test_caps() -> ChatCapabilities {
    ChatCapabilities {
        config: crate::agent::chat::capabilities::ConfigCapability::SessionConfig,
        approvals: true,
        commands: true,
        resume: true,
        multi_turn: true,
    }
}

fn ctx() -> AgentContext {
    AgentContext {
        agent_id: "pi".into(),
        session_id: "s1".into(),
        cwd: cwd(),
        workspace: crate::common::git::WorkspaceSession::main("proj"),
        project_name: "proj".into(),
        env: "local".into(),
        skills: vec![],
        files: vec![],
        mode: "auto".into(),
        prompt: String::new(),
        model_id: None,
        ephemeral: false,
    }
}

/// 平台无关的工作目录（红线 13）。
///
/// 这里不只是风格问题：`project_id` 会作为 `PiRpcProcess::spawn` 的
/// `current_dir` 交给执行层。硬编码 `/tmp/...` 在 Windows 上根本不存在，
/// 本地绿而 Windows CI 红。
fn cwd() -> String {
    std::env::temp_dir().display().to_string()
}

fn command_type(cmd: &Value) -> Option<&str> {
    cmd.get("type").and_then(Value::as_str)
}

fn has_command(commands: &[Value], kind: &str) -> bool {
    commands.iter().any(|cmd| command_type(cmd) == Some(kind))
}

/// 顺序读 fake pi 收到的命令，直到 `kind` 命中的那条（**包含它**）。
///
/// **不套时钟**：命令由被测代码写出，事件驱动等待不消耗墙钟；缺命令时
/// channel 关闭 ⇒ 直接 panic（断言失败）。
async fn commands_until(
    cmds: &mut tokio::sync::mpsc::UnboundedReceiver<Value>,
    kind: &str,
) -> Vec<Value> {
    let mut out = Vec::new();
    while let Some(cmd) = cmds.recv().await {
        let hit = command_type(&cmd) == Some(kind);
        out.push(cmd);
        if hit {
            return out;
        }
    }
    panic!("command channel closed before `{kind}` arrived");
}

/// 顺序读命令流，返回 `kind` 命中的那条（丢弃它之前的命令）。
async fn next_command(cmds: &mut tokio::sync::mpsc::UnboundedReceiver<Value>, kind: &str) -> Value {
    commands_until(cmds, kind)
        .await
        .pop()
        .expect("commands_until always returns the matched command")
}

/// 把当前已排队的命令全部取走（非阻塞）。
fn drain_commands(cmds: &mut tokio::sync::mpsc::UnboundedReceiver<Value>) -> Vec<Value> {
    let mut out = Vec::new();
    while let Ok(cmd) = cmds.try_recv() {
        out.push(cmd);
    }
    out
}

/// **失败可归因（AC3）**：握手失败必须带上 pi 自己的 stderr 尾部。
///
/// 实测 `pi --mode rpc --session <不存在>` → exit 1 + stderr
/// `No session found matching '<id>'`，stdout 零响应。旧行为把这个原因丢在
/// `_stderr` 里，用户只看到 `timed out after 5s` —— 慢且原因错误。
///
/// **所有权契约（缺陷回归）**：握手失败必须**回收**被 spawn 的进程。
///
/// 缺陷背景（2026-10-30）：`start_with` 按值拿到 `proc` 后 `?` 早退，`proc` 被 drop，
/// 而当时 `PiRpcProcess` 没有 `Drop` 实现 ⇒ 每次恢复失败漏一个活着的 pi 进程
/// （应用退出才由收敛表兜底）。修复是进程层 `impl Drop`，本用例从会话层钉住它。
///
/// 变异验证：删掉 `impl Drop for PiRpcProcess` → 本用例红（计数 0）。
#[tokio::test]
async fn failed_handshake_reclaims_the_spawned_process() {
    let probe = KillProbe::new();
    let (proc, release) = fake_pi_failing_handshake_probed("boom", &probe);
    release.send(()).unwrap();

    assert!(
        PiSession::start_with(proc, &ctx(), test_caps())
            .await
            .is_err(),
        "夹具故意让握手失败"
    );
    assert_eq!(probe.count(), 1, "握手失败必须终止被 spawn 的进程");
}

/// 变异验证：`start_with` 里去掉 `.map_err(|e| proc.annotate(e))` → 本用例红。
#[tokio::test]
async fn handshake_failure_carries_the_pi_stderr_tail() {
    let (proc, release) = fake_pi_failing_handshake("No session found matching 'abc'");
    for _ in 0..200 {
        if proc.stderr_tail().contains("No session found") {
            break;
        }
        // @wall-clock-ok stderr 尾部需读循环异步落地（不是逻辑等待）
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
    assert!(
        proc.stderr_tail().contains("No session found"),
        "夹具必须先写入 stderr"
    );
    release.send(()).unwrap();

    let err = match PiSession::start_with(proc, &ctx(), test_caps()).await {
        Ok(_) => panic!("握手已失败，不得返回会话"),
        Err(e) => e,
    };
    let msg = err.to_string();
    assert!(msg.contains("No session found matching 'abc'"), "{msg}");
    assert!(!msg.contains("timed out"), "不得退化成超时: {msg}");
}

/// **首轮 prompt 护栏（真机缺陷）**：`create()` 必须把 `ctx.prompt` 发出去。
///
/// `agent_stream` 首次调用把用户消息放在 `ctx.prompt`，期望 `create()`
/// 内部消费（ACP `acp/adapter.rs` / DeepSeek `deepseek.rs` 都如此）。
/// 不发的话首条消息静默丢失 —— 前端停在 thinking，pi 侧从未收到 prompt。
///
/// 变异验证：删掉 `if !ctx.prompt.is_empty() { proc.send(...) }` → 本用例红。
#[tokio::test]
async fn create_sends_the_first_prompt_from_the_context() {
    let (proc, _fake, mut cmds) = fake_pi_recording(vec![]);
    let mut c = ctx();
    c.prompt = "first message".into();
    let _session = PiSession::start_with(proc, &c, test_caps())
        .await
        .expect("start");

    let seen = next_command(&mut cmds, "prompt").await;
    assert_eq!(seen["message"], "first message");
}

/// 空 prompt 不发命令 —— 续聊/resume 走静默启动，凭空发一个空 prompt
/// 会让 pi 产生一轮空回复。
#[tokio::test]
async fn create_sends_nothing_when_the_context_has_no_prompt() {
    let (proc, _fake, mut cmds) = fake_pi_recording(vec![]);
    let _session = PiSession::start_with(proc, &ctx(), test_caps())
        .await
        .expect("start");

    // `start_with` 返回时握手命令已全部入队；空 prompt 不得再出现 prompt 命令。
    let seen = drain_commands(&mut cmds);
    assert!(
        !has_command(&seen, "prompt"),
        "an empty context prompt must not produce a prompt command"
    );
}

/// **接线护栏（变异验证过）**：`start()` 必须把投影出的配置项放进
/// `SessionStart.config_options`。
///
/// 变异：把 `config_options: configs.snapshot()` 改回 `Vec::new()`
///（即上一轮的缺陷）→ 本用例红。
#[tokio::test]
async fn start_publishes_config_options_in_session_start() {
    let (proc, _fake) = fake_pi();
    let mut session = PiSession::start_with(proc, &ctx(), test_caps())
        .await
        .expect("start");

    let first = session.next().await.expect("event").expect("ok");
    let StreamEvent::SessionStart {
        config_options,
        model,
        ..
    } = first
    else {
        panic!("first event must be SessionStart, got {first:?}");
    };

    let model_opt = find_by_category(&config_options, CATEGORY_MODEL)
        .expect("SessionStart must carry the model option");
    assert_eq!(model_opt.current(), Some("auto/deepseek-v4.1-flash"));
    assert_eq!(model_opt.select_options().len(), 2);

    let level_opt = find_by_category(&config_options, CATEGORY_THOUGHT_LEVEL)
        .expect("SessionStart must carry the thought_level option (AC3)");
    assert_eq!(level_opt.current(), Some("high"));
    assert_eq!(level_opt.select_options().len(), 3);

    assert_eq!(model.as_deref(), Some("auto/deepseek-v4.1-flash"));

    // 第二个是 ContextInit
    assert!(matches!(
        session.next().await.expect("event").expect("ok"),
        StreamEvent::ContextInit { .. }
    ));
}

/// `next()` 按序交付队列里的全部事件。
///
/// 变异验证的**诚实边界**：把 `extend(translate(...))` 改成
/// `extend(translate(...).take(1))` **不会**让本用例变红 —— 因为当前
/// `translate` 每条 pi 事件最多产出 1 条事件，`take(1)` 是语义 no-op。
/// 本用例实际守住的是「多生产者 → 单消费者」的交付顺序（`start` 造的
/// 两条 + 运行期的三条），这个顺序错了前端会在会话建立前收到增量。
#[tokio::test]
async fn next_drains_every_translated_event() {
    // 握手完成后，假 pi 往**事件通道**（无 id）推三条 pi 事件。
    // 走的是真实的 translate 路径 —— 不是往 pending 里塞现成 StreamEvent，
    // 所以「一条 pi 事件产出多个事件」的情形也被覆盖。
    let (proc, _fake) = fake_pi_with_events(vec![
        json!({"type": "message_update",
               "assistantMessageEvent": {"type": "text_delta", "delta": "a"}}),
        json!({"type": "message_update",
               "assistantMessageEvent": {"type": "text_delta", "delta": "b"}}),
        json!({"type": "agent_settled"}),
    ]);
    let mut session = PiSession::start_with(proc, &ctx(), test_caps())
        .await
        .expect("start");
    let _ = session.next().await; // SessionStart
    let _ = session.next().await; // ContextInit

    let mut seen = Vec::new();
    for _ in 0..3 {
        match session.next().await.expect("event").expect("ok") {
            StreamEvent::TextDelta { delta, .. } => seen.push(delta),
            StreamEvent::TurnEnd { .. } => seen.push("end".to_string()),
            other => panic!("unexpected {other:?}"),
        }
    }
    assert_eq!(seen, ["a", "b", "end"]);
}

/// **失败轮不得被 settle 追认为「完成」。**
///
/// 失败与终止是**两条**事件：`turn_end{stopReason:error}` 产出 `Error`，
/// 随后 `agent_settled{aborted:false}` 产出 `TurnEnd`。pi 不认为「上游报错」
/// 算 abort，所以 settle 报的是 `Completed` —— 而 `chat/notify.rs` 明确要求
/// `TurnEnd{error}` 与 Error 事件互斥（否则用户同时收到「会话异常终止」与
/// 「任务完成」两条通知，后者完全是谎报）。
///
/// 跨事件事实（本轮失败过没有）属于会话层，不能放进纯函数的 `translate`。
///
/// 变异验证：把 `absorb` 里的 `turn_failed` 判据去掉（无条件透传 reason）
/// → 本用例变红。
#[tokio::test]
async fn failed_turn_is_not_reported_as_completed() {
    let (proc, _fake) = fake_pi_with_events(vec![
        json!({"type": "turn_end",
               "message": {"role": "assistant", "content": [],
                           "provider": "opencode", "model": "big-pickle",
                           "stopReason": "error"}}),
        json!({"type": "agent_settled", "aborted": false}),
    ]);
    let mut session = PiSession::start_with(proc, &ctx(), test_caps())
        .await
        .expect("start");
    let _ = session.next().await; // SessionStart
    let _ = session.next().await; // ContextInit

    // 第一条是失败本身
    match session.next().await.expect("error").expect("ok") {
        StreamEvent::Error { code, .. } => assert_eq!(code, "E_TURN_FAILED"),
        other => panic!("expected the failure first, got {other:?}"),
    }
    // 第二条是终止 —— 必须是 Error，不能是 Completed
    match session.next().await.expect("turn_end").expect("ok") {
        StreamEvent::TurnEnd { reason, .. } => assert_eq!(
            reason,
            TurnEndReason::Error,
            "失败轮被 settle 报成 Completed → 用户会收到「任务完成」通知"
        ),
        other => panic!("expected TurnEnd, got {other:?}"),
    }
}

/// 上一轮的失败不得泄漏到下一轮（账本在 `TurnEnd` 清零）。
///
/// 注意：pi 传输**不产出 `TurnStart`**（`translate` 没有那个臂），所以账本
/// 的清零点只有 `TurnEnd` 一处 —— 本用例就守住那一条。
#[tokio::test]
async fn failure_state_does_not_leak_into_the_next_turn() {
    let (proc, _fake) = fake_pi_with_events(vec![
        // 第一轮：失败
        json!({"type": "turn_end",
               "message": {"role": "assistant", "content": [],
                           "provider": "p", "model": "m",
                           "stopReason": "error"}}),
        json!({"type": "agent_settled", "aborted": false}),
        // 第二轮：正常完成
        json!({"type": "agent_settled", "aborted": false}),
    ]);
    let mut session = PiSession::start_with(proc, &ctx(), test_caps())
        .await
        .expect("start");
    let _ = session.next().await; // SessionStart
    let _ = session.next().await; // ContextInit

    let mut reasons = Vec::new();
    // **有界读取**（与 `next_drains_every_translated_event` 同形）：
    // `while let Some(_) = session.next().await` 依赖事件流关闭，而假 pi
    // 不会关流 —— 那种写法会让用例永久阻塞。
    // settle 后现在还会交付 `Meta`（get_session_stats 遥测，与本用例无关），
    // 跳过即可；guard 上限防死循环。
    let mut guard = 0;
    while reasons.len() < 2 && guard < 8 {
        guard += 1;
        match session.next().await.expect("event").expect("ok") {
            StreamEvent::Meta { .. } | StreamEvent::Error { .. } => {}
            StreamEvent::TurnEnd { reason, .. } => reasons.push(reason),
            other => panic!("unexpected {other:?}"),
        }
    }
    assert_eq!(
        reasons,
        [TurnEndReason::Error, TurnEndReason::Completed],
        "第二轮的 settle 必须恢复为 Completed（否则正常完成的轮永远报错）"
    );
}

/// **接入护栏（AC7）**：`confirm` 审批 → 允许 → 回 `{confirmed: true}`。
///
/// 变异：把 `answer_ui_request` 里的 `confirmed` 改成别的字段名 →
/// pi 侧永远等不到回答，工具卡住不返回。
#[tokio::test]
async fn approve_confirm_sends_confirmed_true() {
    let (proc, _fake, mut cmds) = fake_pi_recording(vec![
        json!({"type": "extension_ui_request", "id": "req-1", "method": "confirm",
               "title": "Run?", "message": "rm -rf /tmp/x"}),
    ]);
    let mut session = PiSession::start_with(proc, &ctx(), test_caps())
        .await
        .expect("start");
    let _ = session.next().await; // SessionStart
    let _ = session.next().await; // ContextInit

    // 下一个事件应当是审批请求
    let approval = session.next().await.expect("event").expect("ok");
    assert!(
        matches!(&approval, StreamEvent::RequestApproval { call_id, tool, .. }
                 if call_id == "req-1" && tool == "pi.confirm"),
        "expected approval, got {approval:?}"
    );

    session
        .send(SessionRequest::Approve {
            call_id: "req-1".into(),
            allow: true,
        })
        .await
        .expect("approve");

    // 找到回写的 extension_ui_response
    let response = next_command(&mut cmds, "extension_ui_response").await;
    assert_eq!(response["id"], "req-1");
    assert_eq!(response["confirmed"], true);
}

/// 拒绝 `confirm` → `confirmed: false`。
///
/// 不是 `cancelled`：pi 把 `cancelled` 读作「用户关掉弹窗、没做选择」，
/// 与「明确拒绝」是两种状态（pi-acp 的实现同样回 `confirmed: false`）。
#[tokio::test]
async fn deny_confirm_sends_confirmed_false() {
    let (proc, _fake, mut cmds) = fake_pi_recording(vec![
        json!({"type": "extension_ui_request", "id": "req-2", "method": "confirm",
               "message": "ok?"}),
    ]);
    let mut session = PiSession::start_with(proc, &ctx(), test_caps())
        .await
        .expect("start");
    let _ = session.next().await;
    let _ = session.next().await;
    let _ = session.next().await;

    session
        .send(SessionRequest::Approve {
            call_id: "req-2".into(),
            allow: false,
        })
        .await
        .expect("deny");

    let response = next_command(&mut cmds, "extension_ui_response").await;
    assert_eq!(response["confirmed"], false);
    assert!(response.get("cancelled").is_none());
}

/// `select` 允许 → 回第一项；不是 `confirmed`。
#[tokio::test]
async fn approve_select_sends_first_option_value() {
    let (proc, _fake, mut cmds) = fake_pi_recording(vec![
        json!({"type": "extension_ui_request", "id": "req-3", "method": "select",
               "title": "Pick", "options": ["Allow once", "Deny"]}),
    ]);
    let mut session = PiSession::start_with(proc, &ctx(), test_caps())
        .await
        .expect("start");
    let _ = session.next().await;
    let _ = session.next().await;
    let _ = session.next().await;

    session
        .send(SessionRequest::Approve {
            call_id: "req-3".into(),
            allow: true,
        })
        .await
        .expect("allow select");

    let response = next_command(&mut cmds, "extension_ui_response").await;
    assert_eq!(response["value"], "Allow once");
    assert!(response.get("confirmed").is_none());
}

/// 拒绝 `select` → `cancelled`（选项列表里没有「否」的语义槽位）。
#[tokio::test]
async fn deny_select_sends_cancelled() {
    let (proc, _fake, mut cmds) = fake_pi_recording(vec![
        json!({"type": "extension_ui_request", "id": "req-4", "method": "select",
               "options": ["Allow once", "Always"]}),
    ]);
    let mut session = PiSession::start_with(proc, &ctx(), test_caps())
        .await
        .expect("start");
    let _ = session.next().await;
    let _ = session.next().await;
    let _ = session.next().await;

    session
        .send(SessionRequest::Approve {
            call_id: "req-4".into(),
            allow: false,
        })
        .await
        .expect("deny select");

    let response = next_command(&mut cmds, "extension_ui_response").await;
    assert_eq!(response["cancelled"], true);
    assert!(response.get("value").is_none());
}

/// 未知 id 的回答被静默忽略 —— 重复回答会让 pi 收到无法匹配的响应。
#[tokio::test]
async fn approve_unknown_request_is_ignored() {
    let (proc, _fake, mut cmds) = fake_pi_recording(vec![]);
    let mut session = PiSession::start_with(proc, &ctx(), test_caps())
        .await
        .expect("start");

    session
        .send(SessionRequest::Approve {
            call_id: "never-issued".into(),
            allow: true,
        })
        .await
        .expect("must not error");

    // 顺序栅栏：再发一条已知请求（Cancel → abort）。pump 按序处理，abort 到达
    // 即证明上面的未知 Approve 已被处理完；此时队列里不应有 extension_ui_response。
    session.send(SessionRequest::Cancel).await.expect("cancel");
    let seen = commands_until(&mut cmds, "abort").await;
    assert!(
        !has_command(&seen, "extension_ui_response"),
        "unknown approval must not be answered"
    );
}

/// **Turn 带 model_id 时必须先切模型再发 prompt**（与 ACP 同契约）。
///
/// 变异验证：把 `handle_request` 的 Turn 分支改回忽略 `model_id` → 本用例红。
/// 忽略的后果是「用户选了模型、实际用默认模型跑」——会话内 `configOptions`
/// 随后回报真实模型，看起来像列表数据不一致。
#[tokio::test]
async fn turn_with_model_switches_before_prompt() {
    let (proc, _fake, mut cmds) = fake_pi_recording(vec![]);
    let mut session = PiSession::start_with(proc, &ctx(), test_caps())
        .await
        .expect("start");
    let _ = session.next().await;
    let _ = session.next().await;

    session
        .send(SessionRequest::Turn {
            prompt: "hi".into(),
            model_id: Some("deepseek-flash".into()),
        })
        .await
        .expect("turn");

    // 收集 pump 发出的命令，断言 set_model 早于 prompt
    let mut order = Vec::new();
    while order.len() < 2 {
        let cmd = cmds.recv().await.expect("command channel closed");
        if let Some(t @ ("set_model" | "prompt")) = command_type(&cmd) {
            order.push(t.to_string());
        }
    }
    assert_eq!(
        order,
        ["set_model", "prompt"],
        "model must be switched before the prompt is sent"
    );
}

/// `model_id` 是认不出来的复合串（`provider/model`）时切不动 —— 必须
/// **降级为不切**并继续本轮，而不是让用户发消息直接失败。
#[tokio::test]
async fn unknown_model_id_does_not_block_the_turn() {
    let (proc, _fake, mut cmds) = fake_pi_recording(vec![]);
    let mut session = PiSession::start_with(proc, &ctx(), test_caps())
        .await
        .expect("start");
    let _ = session.next().await;
    let _ = session.next().await;

    session
        .send(SessionRequest::Turn {
            prompt: "hi".into(),
            // 历史遗留的复合串形态，set_model 认不出来
            model_id: Some("ark-coding-plan/ark-code-latest".into()),
        })
        .await
        .expect("turn must not fail on an unusable model id");

    // prompt 仍要发出去
    next_command(&mut cmds, "prompt").await;
}

/// **降级必须可见**：模型没切成功时，用户必须收到一条 `E_MODEL_NOT_APPLIED`。
///
/// 变异验证：把 `handle_request` 的 `Err` 分支改回只 `log::warn!` → 本用例红。
/// 只打日志的话，用户看到的是「选了模型却没生效，UI 上什么都没有」。
#[tokio::test]
async fn model_switch_failure_surfaces_an_error_event() {
    let (proc, _fake, _cmds) = fake_pi_recording(vec![]);
    let mut session = PiSession::start_with(proc, &ctx(), test_caps())
        .await
        .expect("start");
    let _ = session.next().await;
    let _ = session.next().await;

    session
        .send(SessionRequest::Turn {
            prompt: "hi".into(),
            model_id: Some("does-not-exist".into()),
        })
        .await
        .expect("turn");

    let mut seen = None;
    while let Some(Ok(ev)) = session.next().await {
        if let StreamEvent::Error { code, .. } = &ev {
            seen = Some(code.clone());
            break;
        }
    }
    assert_eq!(
        seen.as_deref(),
        Some("E_MODEL_NOT_APPLIED"),
        "a silent model-switch failure is exactly the bug we are fixing"
    );
}

/// **历史遗留的复合串要能被翻译**：`provider/model` → 裸 id + provider。
///
/// 旧版 Pi 走 `--list-models` 表格（`provider/model`），那个解析器已删除；
/// 但用户机器上可能还存着旧版 tab 持久化的 `modelId`。不翻译的话，这些会话
/// 选中的模型永远切不动。
///
/// 变异验证：把 `provider_of` 的「拆尾段」回退 → 本用例红。
#[tokio::test]
async fn composite_model_id_is_translated_to_bare_id_and_provider() {
    let (proc, _fake, mut cmds) = fake_pi_recording(vec![]);
    let mut session = PiSession::start_with(proc, &ctx(), test_caps())
        .await
        .expect("start");
    let _ = session.next().await;
    let _ = session.next().await;

    // 假 pi 的列表里有 `deepseek-flash`（provider=`deepseek`）。
    session
        .send(SessionRequest::Turn {
            prompt: "hi".into(),
            model_id: Some("deepseek/deepseek-flash".into()),
        })
        .await
        .expect("turn");

    let cmd = next_command(&mut cmds, "set_model").await;
    assert_eq!(
        cmd["provider"], "deepseek",
        "provider must come from the list"
    );
    assert_eq!(
        cmd["modelId"], "deepseek-flash",
        "modelId must be the bare id, not the composite string"
    );
}

/// `resume_id()` 必须给出 pi 的 native session id。
///
/// 这条不是锦上添花：`conversation/adapters/pi.rs::resume_command` 已能把它
/// 拼成 `pi --session <id>`，返回 `None` 会让「历史会话 → 继续聊」整条入口消失，
/// 且没有任何报错。
#[tokio::test]
async fn resume_id_comes_from_the_handshake() {
    let (proc, _fake) = fake_pi();
    let session = PiSession::start_with(proc, &ctx(), test_caps())
        .await
        .expect("start");
    assert_eq!(
        session.resume_id().as_deref(),
        Some("01a15cec-9454-7596-9016-6069189d7d4e")
    );
}

/// `resume` 能力位必须与 `resume_id()` 一致 —— 声明 false 会让前端隐藏入口，
/// 而实现其实可用。
#[tokio::test]
async fn capabilities_declare_resume_because_it_works() {
    let (proc, _fake) = fake_pi();
    let mut session = PiSession::start_with(proc, &ctx(), test_caps())
        .await
        .expect("start");
    match session.next().await.expect("event").expect("ok") {
        StreamEvent::SessionStart { capabilities, .. } => {
            assert!(
                capabilities.resume,
                "resume_id() is implemented, declare it"
            );
            assert!(capabilities.approvals, "approvals are mapped, declare it");
        }
        other => panic!("first event must be SessionStart, got {other:?}"),
    }
}

/// **根因护栏**：`request_channel()` 必须返回 `Some`。
///
/// 真机「Pi 一直 thinking」的根因就在这里：`spawn_session_pipeline` 只在
/// 它非 `None` 时把会话注册进 `AgentChatManager`，而 `agent_stream` 的续聊
/// 分支靠 `manager.owns()` 判断。返回 `None`（默认实现）会让每轮发消息都
/// `create()` 一个新会话 —— 新会话握手后从不发 prompt，前端永远收不到
/// 任何增量，只能停在 thinking。**且没有任何报错**。
///
/// 变异验证：删掉 `request_channel` 的实现（回落默认 `None`）→ 本用例红。
#[tokio::test]
async fn exposes_a_request_channel_so_turns_can_be_routed() {
    let (proc, _fake) = fake_pi();
    let session = PiSession::start_with(proc, &ctx(), test_caps())
        .await
        .expect("start");
    assert!(
        session.request_channel().is_some(),
        "without a request channel the session is never registered and every \
         message starts a brand-new session"
    );
}

/// `send()` 必须经 pump 生效：把 `Turn` 交给会话后，假 pi 应收到 `prompt`。
///
/// 变异验证：把 `send()` 改成无条件 `Ok(())`（不转发）→ 本用例红。
#[tokio::test]
async fn send_delivers_the_prompt_to_pi() {
    let (proc, _fake, mut cmds) = fake_pi_recording(vec![]);
    let mut session = PiSession::start_with(proc, &ctx(), test_caps())
        .await
        .expect("start");
    let _ = session.next().await;
    let _ = session.next().await;

    session
        .send(SessionRequest::Turn {
            prompt: "hello pi".into(),
            model_id: None,
        })
        .await
        .expect("send turn");

    let seen = next_command(&mut cmds, "prompt").await;
    assert_eq!(seen["message"], "hello pi");
}

/// 切模型：已是当前值时不发命令；否则发 `set_model` 并重新拉档位。
#[tokio::test]
async fn set_config_option_is_a_no_op_when_already_current() {
    let (proc, _fake) = fake_pi();
    let mut session = PiSession::start_with(proc, &ctx(), test_caps())
        .await
        .expect("start");
    let _ = session.next().await; // SessionStart
    let _ = session.next().await; // ContextInit

    // 切到当前值 → 不发命令、不产生 ConfigOptionUpdate
    session
        .send(SessionRequest::SetConfigOption {
            config_id: MODEL_CONFIG_ID.into(),
            value: SessionConfigValue::Text("auto/deepseek-v4.1-flash".into()),
        })
        .await
        .expect("no-op switch");

    assert!(
        session.pending.is_empty(),
        "切到当前值不应产生任何事件（多余的往返会让 UI 闪一下）"
    );
}

// ── get_session_stats → Meta（上下文用量遥测） ──────────────────

/// 满额载荷：全部字段映射到 `Usage`。
#[test]
fn meta_from_stats_maps_the_full_payload() {
    let data = json!({
        "tokens": {"input": 1234, "output": 567,
                   "cacheRead": 197_400, "cacheWrite": 1_200},
        "contextUsage": {"tokens": 205_000, "contextWindow": 1_000_000,
                          "percent": 20.5}
    });
    let Some(StreamEvent::Meta {
        session_id,
        model,
        usage,
    }) = meta_from_stats("s1", "auto/dv4", &data)
    else {
        panic!("full payload must produce a Meta event");
    };
    assert_eq!(session_id, "s1");
    assert_eq!(model.as_deref(), Some("auto/dv4"));
    let usage = usage.expect("usage");
    assert_eq!(usage.input_tokens, Some(1234));
    assert_eq!(usage.output_tokens, Some(567));
    assert_eq!(usage.context_tokens, Some(205_000));
    assert_eq!(usage.context_limit, Some(1_000_000));
    assert_eq!(usage.cache_read_tokens, Some(197_400));
    assert_eq!(usage.cache_write_tokens, Some(1_200));
}

/// `contextUsage` 整体缺失（无模型/无窗口信息时 pi 省略它）仍产出 Meta ——
/// 只有累计 token 也有价值（命中率、已用回退）。
#[test]
fn meta_from_stats_without_context_usage_still_reports_tokens() {
    let data = json!({
        "tokens": {"input": 10, "output": 20, "cacheRead": 5, "cacheWrite": 1}
    });
    let Some(StreamEvent::Meta { usage, .. }) = meta_from_stats("s1", "m", &data) else {
        panic!("cumulative tokens alone must still produce a Meta event");
    };
    let usage = usage.expect("usage");
    assert_eq!(usage.input_tokens, Some(10));
    assert_eq!(usage.output_tokens, Some(20));
    assert_eq!(usage.context_tokens, None);
    assert_eq!(usage.context_limit, None);
}

/// `tokens` 缺失返回 `None` —— 一条没有任何 token 数据的 stats 不值得发空 Meta。
#[test]
fn meta_from_stats_without_tokens_returns_none() {
    let data = json!({"contextUsage": {"tokens": 1, "contextWindow": 2}});
    assert!(meta_from_stats("s1", "m", &data).is_none());
    // 空对象同理。
    assert!(meta_from_stats("s1", "m", &json!({})).is_none());
}

/// compaction 后 `contextUsage.tokens/percent` 为 null 是**正常降级**
///（到新 assistant 响应前 pi 给不出估计）—— 按字段缺失处理，不丢弃整条。
#[test]
fn meta_from_stats_treats_null_context_fields_as_missing() {
    let data = json!({
        "tokens": {"input": 1, "output": 2},
        "contextUsage": {"tokens": null, "contextWindow": 1_000_000, "percent": null}
    });
    let Some(StreamEvent::Meta { usage, .. }) = meta_from_stats("s1", "m", &data) else {
        panic!("must not drop the whole Meta on compaction-null context tokens");
    };
    let usage = usage.expect("usage");
    assert_eq!(usage.context_tokens, None);
    assert_eq!(usage.context_limit, Some(1_000_000));
}

/// `model` 为空串时 `Meta.model` 为 `None`（未知模型的诚实降级）。
#[test]
fn meta_from_stats_with_empty_model_reports_none() {
    let data = json!({"tokens": {"input": 1}});
    let Some(StreamEvent::Meta { model, .. }) = meta_from_stats("s1", "", &data) else {
        panic!("must produce Meta");
    };
    assert!(model.is_none());
}

/// **接入护栏**：`agent_settled` 后 `next()` 必须拉取 `get_session_stats`
/// 并把产物作为 `Meta` 交付 —— 这是前端计量器的唯一真实数据源。
///
/// model 取会话当前模型（握手 `get_state` 缓存的那份）。
#[tokio::test]
async fn settled_turn_pulls_session_stats_into_a_meta_event() {
    let (proc, _fake) = fake_pi_with_events(vec![json!({
        "type": "agent_settled", "aborted": false
    })]);
    let mut session = PiSession::start_with(proc, &ctx(), test_caps())
        .await
        .expect("start");
    let _ = session.next().await; // SessionStart
    let _ = session.next().await; // ContextInit

    match session.next().await.expect("event").expect("ok") {
        StreamEvent::TurnEnd { reason, .. } => assert_eq!(reason, TurnEndReason::Completed),
        other => panic!("expected TurnEnd after settle, got {other:?}"),
    }
    match session.next().await.expect("meta").expect("ok") {
        StreamEvent::Meta { model, usage, .. } => {
            assert_eq!(
                model.as_deref(),
                Some("auto/deepseek-v4.1-flash"),
                "model must come from the session's current selection"
            );
            let usage = usage.expect("usage");
            assert_eq!(usage.context_tokens, Some(205_000));
            assert_eq!(usage.context_limit, Some(1_000_000));
            assert_eq!(usage.cache_read_tokens, Some(197_400));
        }
        other => panic!("expected Meta after the settled turn, got {other:?}"),
    }
}

/// **统计拉不到不打断对话流**：旧版 pi 无 `get_session_stats` → 只跳过本次
/// Meta，**不发 Error 事件**（遥测缺失不等于回合失败）。
#[tokio::test]
async fn stats_failure_does_not_surface_an_error_event() {
    let (proc, _fake, _cmds) = fake_pi_replying(
        vec![json!({"type": "agent_settled", "aborted": false})],
        StatsReply::Failure,
    );
    let mut session = PiSession::start_with(proc, &ctx(), test_caps())
        .await
        .expect("start");
    let _ = session.next().await; // SessionStart
    let _ = session.next().await; // ContextInit

    match session.next().await.expect("event").expect("ok") {
        StreamEvent::TurnEnd { .. } => {}
        other => panic!("expected TurnEnd, got {other:?}"),
    }
    // 有界读取：没有 Meta、也没有 Error —— 下一轮 next() 只能等到超时。
    // @wall-clock-ok 负向断言：stats 失败不得产出事件（观察窗）
    let next = tokio::time::timeout(Duration::from_millis(300), session.next()).await;
    assert!(
        next.is_err(),
        "stats failure must not emit Meta or Error; got {next:?}"
    );
}

/// **解耦护栏**：`agent_settled` 后 TurnEnd 必须立即交付，不等 stats RPC ——
/// 拉取被推迟到事件空闲窗口（`pending` 排空后的循环顶部），回合终点的
/// 交付延迟与遥测延迟解耦。假 pi 对 `get_session_stats` 连错误信封都不回
///（比 `Failure` 更恶劣，旧请求只能等超时），TurnEnd 仍须在远小于
/// `STATS_TIMEOUT` 的窗口内到达。
#[tokio::test]
async fn turn_end_is_delivered_without_waiting_for_stats() {
    let (proc, _fake, _cmds) = fake_pi_replying(
        vec![json!({"type": "agent_settled", "aborted": false})],
        StatsReply::Silent,
    );
    let mut session = PiSession::start_with(proc, &ctx(), test_caps())
        .await
        .expect("start");
    let _ = session.next().await; // SessionStart
    let _ = session.next().await; // ContextInit

    let ev = session
        .next()
        .await
        .expect("TurnEnd must not wait for the stats rpc");
    assert!(
        matches!(ev, Ok(StreamEvent::TurnEnd { .. })),
        "expected TurnEnd right after settle, got {ev:?}"
    );
}
