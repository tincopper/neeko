//! Session unit tests (moved verbatim from the former inline `#[cfg(test)] mod tests`).

use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;

use anyhow::Result;
use lsp_server::{Message, RequestId, Response, ResponseError};
use serde_json::json;

use crate::lsp::attempt_diagnostics::AttemptDiagnostics;
use crate::lsp::plugin::LspPlugin;
use crate::lsp::session::lifecycle::{crash_message, Lifecycle};
use crate::lsp::session::request::PendingSender;
use crate::lsp::session::status::LspSessionStatus;
use crate::lsp::session::testing::{stub_session, stub_session_with_writer, RecordingTransport};
use crate::lsp::transport::LspTransport;

use super::capabilities::{
    build_client_capabilities, init_options_for, merge_client_capabilities,
    merge_extended_client_capabilities_into_init_options, parse_initialize_response,
};
use super::events::{emit_session_error, on_reader_exit, panic_payload_message, publish_status};
use super::pending::await_init_response;
use super::session::{request_timeout_for, LspSession};

fn err_response(message: &str) -> Message {
    Message::Response(Response {
        id: RequestId::from(1),
        result: None,
        error: Some(ResponseError {
            code: -32603,
            message: message.to_string(),
            data: None,
        }),
    })
}

#[test]
fn surfaces_server_error_message() {
    let err = parse_initialize_response(err_response(
        "Could not find a valid TypeScript installation",
    ))
    .unwrap_err();
    assert!(
        err.to_string()
            .contains("Could not find a valid TypeScript installation"),
        "server error message must be surfaced, got: {err}"
    );
}

#[test]
fn ok_response_returns_capabilities() {
    let msg = Message::Response(Response::new_ok(
        RequestId::from(1),
        json!({"capabilities": {}}),
    ));
    let caps = parse_initialize_response(msg).unwrap();
    assert_eq!(caps["capabilities"], json!({}));
}

#[test]
fn empty_response_reports_no_result() {
    let msg = Message::Response(Response {
        id: RequestId::from(1),
        result: None,
        error: None,
    });
    let err = parse_initialize_response(msg).unwrap_err();
    assert!(err.to_string().contains("no result"), "got: {err}");
}

#[test]
fn non_response_message_is_rejected() {
    let msg = Message::Notification(lsp_server::Notification::new(
        "initialized".to_string(),
        json!({}),
    ));
    let err = parse_initialize_response(msg).unwrap_err();
    assert!(
        err.to_string().contains("unexpected message type"),
        "got: {err}"
    );
}

#[test]
fn client_capabilities_advertise_snippet_support() {
    let caps = build_client_capabilities();
    // JDT 扩展字段走 initializationOptions：capabilities 下绝不能出现残留。
    assert!(caps.get("extendedClientCapabilities").is_none());
    assert_eq!(
        caps["textDocument"]["completion"]["completionItem"]["snippetSupport"],
        json!(true),
        "snippetSupport must be advertised so servers return snippet insertText \
             (function completions auto-fill parameters, IDEA-style)"
    );
    // Hover / documentation formats must be preserved.
    assert_eq!(
        caps["textDocument"]["hover"]["contentFormat"],
        json!(["markdown", "plaintext"])
    );
    assert_eq!(
        caps["textDocument"]["completion"]["completionItem"]["documentationFormat"],
        json!(["markdown", "plaintext"])
    );
    // Completion items must carry documentation so the info panel can show
    // function documentation hints (the master-detail right column).
    assert_eq!(
        caps["textDocument"]["completion"]["completionItem"]["documentation"],
        json!(true),
        "documentation must be advertised so servers include per-item docs"
    );
}

/// 红线 14：我们向**所有**服务器声明了「能通过 `completionItem/resolve` 取回
/// `additionalTextEdits`」，就必须真的发得出去 —— 消费者是前端的通用 resolver
///（`src/features/lsp/hooks/lspCompletionResolve.ts`），不区分语言。
///
/// 为什么是全局而非按插件声明（实测 2026-09-19，同一探针、同一未导入符号场景）：
///   - rust-analyzer 1.97.1：不声明 → **丢弃全部** flyimport 候选（108 项无 HashMap）；
///     声明 → 候选出现且编辑走 resolve（返回 `use std::collections::HashMap;`）
///   - jdtls 1.61.0：不声明 → 33 项全部内联；声明 → 改走 resolve
///     （resolve 返回 `import java.awt.List;`）
///   - gopls v0.23.0：恒内联，对此声明无感
///
/// 三种策略由**同一套**通用 resolver 兜住，故能力声明不带语言差异。
#[test]
fn client_capabilities_advertise_additional_text_edits_resolve() {
    let caps = build_client_capabilities();
    let props = caps["textDocument"]["completion"]["completionItem"]["resolveSupport"]
        ["properties"]
        .as_array()
        .expect("resolveSupport.properties must be declared");
    assert_eq!(
        props,
        &vec![json!("additionalTextEdits")],
        "without this declaration servers may drop every auto-import candidate \
             (rust-analyzer 1.97.1 measured)"
    );
    // 刻意**不**声明 documentation / detail：多声明会让服务器把文档一并推迟，
    // 补全信息面板在 resolve 返回前渲染为空。
    assert!(
        !props.iter().any(|p| p == "documentation" || p == "detail"),
        "do not defer documentation/detail — the info panel would render empty until \
             completionItem/resolve returns"
    );
}

/// 红线 14（声明 = 行为契约）：`textDocument.implementation.linkSupport` 声明我们
/// 消费 `LocationLink` 形态的实现位置。消费者（同一 diff）：后端
/// `lsp_go_to_implementation`（`UnifiedLocation` 归一）+ 前端 `lspGoToImplementation`。
/// 缺声明是「该声明却没声明」方向的违约（红线 14 两面同罪）。
///
/// 同时**不得**全局声明 `typeHierarchy`：rust-analyzer 不支持（实测 `unknown
/// request`），层次视图可用性一律以服务器自述为准（`lsp_server_capabilities`）。
#[test]
fn client_capabilities_advertise_implementation_links_without_type_hierarchy() {
    let caps = build_client_capabilities();
    assert_eq!(
        caps["textDocument"]["implementation"]["linkSupport"],
        json!(true),
        "implementation 的消费者是 lsp_go_to_implementation（LocationLink 归一），必须声明"
    );
    assert!(
        caps["textDocument"].get("typeHierarchy").is_none(),
        "typeHierarchy 不得全局声明：rust-analyzer 不支持（假声明，红线 14）"
    );
}

/// 红线 14（声明 = 行为契约）：必须声明 `codeActionLiteralSupport` 否则 jdtls
/// 丢弃全部 quickfix（`isSupportedCodeActionKind` 对未声明 valueSet 恒 false，
/// 实测 2026-09-22：Java 未导入包无任何修复项，而 gopls 不检查故 Go 正常）。
///
/// 同时**不得**声明 `resolveSupport`：本栈没有 `codeAction/resolve` 通道，声明会让
/// jdtls 把 edit 全部推迟到 resolve（同 `resolveAdditionalTextEditsSupport` 事故，
/// 2026-09-18 —— 能力声明必须与消费实现一一对应）。
#[test]
fn client_capabilities_advertise_code_action_literal_support_without_resolve() {
    let caps = build_client_capabilities();
    let value_set = caps["textDocument"]["codeAction"]["codeActionLiteralSupport"]
        ["codeActionKind"]["valueSet"]
        .as_array()
        .expect("codeActionKind.valueSet must be declared (jdtls drops all quickfix without it)");
    assert!(
        value_set.iter().any(|v| v == "quickfix"),
        "quickfix kind must be in valueSet — jdtls filters every code action through it"
    );
    // 不声明 resolveSupport：无 `codeAction/resolve` 消费实现。
    assert!(
            caps["textDocument"]["codeAction"].get("resolveSupport").is_none(),
            "do not declare codeAction.resolveSupport — no codeAction/resolve channel exists; \
             jdtls would defer every edit to resolve (same trap as resolveAdditionalTextEditsSupport)"
        );
}

/// 红线 14（声明 = 行为契约）：客户端**不得**再声明 `textDocument.publishDiagnostics`
/// 下的「关联位置」能力 —— 全仓没有任何渲染消费点，声明它只会让服务器为每条
/// 诊断附加我们永不显示的关联位置（纯 IPC / 内存开销）。与 `codeAction.resolveSupport`
/// 同族：**消费点不存在 ⇒ 不声明**；要恢复必须先有渲染实现（并同步改本用例）。
///
/// 断言的形状是「该能力键不存在」而不是「某子键为 false」（AC2 以 grep 零命中为据，
/// 这里刻意不在代码里复述该 capability 名）。
#[test]
fn client_capabilities_do_not_advertise_publish_diagnostics_extras() {
    let caps = build_client_capabilities();
    assert!(
        caps["textDocument"]["publishDiagnostics"].is_null(),
        "不得声明 textDocument.publishDiagnostics::关联位置 —— 全仓无消费点 \
             (红线 14); got: {:?}",
        caps["textDocument"]["publishDiagnostics"]
    );
}

#[test]
fn merge_extended_capabilities_into_init_options_inserts_when_present() {
    let plugin = LspPlugin::builtin("java", &["java"], "jdtls", &["jdtls"], None)
        .with_extended_client_capabilities(serde_json::json!({
            "classFileContentsSupport": true,
            "progressReportProvider": true
        }));
    // 空对象基底：仅插入 extendedClientCapabilities。
    let merged = merge_extended_client_capabilities_into_init_options(json!({}), &plugin);
    assert_eq!(
        merged["extendedClientCapabilities"]["classFileContentsSupport"],
        json!(true)
    );
    assert_eq!(
        merged["extendedClientCapabilities"]["progressReportProvider"],
        json!(true)
    );
    // 预置键保留：插件原有 initializationOptions 键不受影响。
    let merged =
        merge_extended_client_capabilities_into_init_options(json!({ "existing": 1 }), &plugin);
    assert_eq!(merged["existing"], json!(1));
    assert_eq!(
        merged["extendedClientCapabilities"]["classFileContentsSupport"],
        json!(true)
    );
}

#[test]
fn merge_extended_capabilities_into_init_options_passthrough_without_field() {
    let plugin = LspPlugin::builtin("rust", &["rs"], "rust-analyzer", &["rust-analyzer"], None);
    let before = json!({ "existing": 1 });
    let after = merge_extended_client_capabilities_into_init_options(before.clone(), &plugin);
    assert_eq!(after, before, "无扩展字段时初始化选项必须与之前字节一致");
    assert!(after.get("extendedClientCapabilities").is_none());
    // 非对象输入无扩展字段时同样原样返回。
    let before = json!("garbage");
    let after = merge_extended_client_capabilities_into_init_options(before.clone(), &plugin);
    assert_eq!(after, before);
}

#[test]
fn init_options_absent_for_plugin_without_options() {
    let plugin = LspPlugin::builtin("rust", &["rs"], "rust-analyzer", &["rust-analyzer"], None);
    assert!(
        init_options_for(&plugin).is_none(),
        "无选项/无扩展能力的插件不得注入 initializationOptions"
    );
}

#[test]
fn init_options_present_when_plugin_declares_any() {
    let with_opts = LspPlugin::builtin("go", &["go"], "gopls", &["gopls"], None)
        .with_initialization_options(json!({ "a": 1 }));
    assert_eq!(init_options_for(&with_opts), Some(json!({ "a": 1 })));

    let with_caps = LspPlugin::builtin("java", &["java"], "jdtls", &["jdtls"], None)
        .with_extended_client_capabilities(json!({ "classFileContentsSupport": true }));
    let opts = init_options_for(&with_caps).expect("extended caps → Some payload");
    assert_eq!(
        opts["extendedClientCapabilities"]["classFileContentsSupport"],
        json!(true)
    );
}

#[test]
fn merge_extended_capabilities_into_init_options_replaces_non_object() {
    let plugin = LspPlugin::builtin("java", &["java"], "jdtls", &["jdtls"], None)
        .with_extended_client_capabilities(serde_json::json!({
            "classFileContentsSupport": true
        }));
    // 非对象基底无法合并且无保留价值：一律返回仅含扩展字段的新对象。
    let merged = merge_extended_client_capabilities_into_init_options(json!("garbage"), &plugin);
    assert_eq!(
        merged,
        json!({ "extendedClientCapabilities": { "classFileContentsSupport": true } })
    );
}

/// No-op transport for tests that do not touch IPC.
struct NoopTransport;

impl LspTransport for NoopTransport {
    fn push_diagnostics(&self, _: &str, _: &str, _: serde_json::Value, _: Option<i64>) {}
}

/// 以本测试进程为 pid 的会话：进程活着 ⇒ 内存采样（非 Windows）必然成功。
///
/// 两个平台整测试共用这一处构造（平台差异只在断言侧；门控挂在 item 级，
/// 见红线 10 的门控粒度要求）。
fn live_process_session() -> LspSession {
    LspSession {
        process_pid: Some(std::process::id()),
        ..stub_session(Arc::new(NoopTransport), PROJECT, LANG, SERVER)
    }
}

/// Regression: `snapshot_server_info` must sample live RSS, not return the
/// static spawn-time metadata (`memory_mb` was always 0.0 before the fix).
/// 本测试进程活着 ⇒ 采样必须成功。
#[cfg(not(target_os = "windows"))]
#[test]
fn snapshot_server_info_refreshes_live_memory() {
    let info = live_process_session().snapshot_server_info();
    assert!(
        info.memory_mb > 0.0,
        "expected live RSS sample, got {}",
        info.memory_mb
    );
}

/// Windows：内存采样按设计跳过（`platform/process_memory/windows.rs` 返回 `None`）
/// → `memory_mb` 必须恒为 0.0。这条断言把该契约钉在 Windows 侧。
#[cfg(target_os = "windows")]
#[test]
fn snapshot_server_info_memory_is_zero_on_windows() {
    let info = live_process_session().snapshot_server_info();
    assert_eq!(info.memory_mb, 0.0);
}

// ── plugin 专属 client capabilities 合并（P1：rust-analyzer runnables）──

/// 未声明扩展的插件（gopls / jdtls / 自定义）→ capabilities **逐字节不变**。
#[test]
fn merge_client_capabilities_is_identity_without_plugin_extension() {
    let plugin = LspPlugin::builtin("go", &["go"], "gopls", &["gopls"], None);
    let base = build_client_capabilities();
    assert_eq!(merge_client_capabilities(base.clone(), &plugin), base);
}

/// 声明了扩展的插件 → 顶层 key 合并进基础集，其余键保持不变。
#[test]
fn merge_client_capabilities_adds_plugin_top_level_keys() {
    let plugin = LspPlugin::builtin("rust", &["rs"], "rust-analyzer", &["rust-analyzer"], None)
        .with_client_capabilities(json!({
            "experimental": { "runnables": { "kinds": ["cargo", "shell"] } }
        }));
    let merged = merge_client_capabilities(build_client_capabilities(), &plugin);
    assert_eq!(
        merged["experimental"]["runnables"]["kinds"],
        json!(["cargo", "shell"])
    );
    // 基础集未被破坏
    assert_eq!(merged["window"]["workDoneProgress"], json!(true));
    assert!(merged["textDocument"]["hover"].is_object());
}

/// 非对象形态（异常插件配置）→ 退回基础集，不猜语义。
#[test]
fn merge_client_capabilities_falls_back_on_non_object_extension() {
    let plugin = LspPlugin::builtin("rust", &["rs"], "rust-analyzer", &["rust-analyzer"], None)
        .with_client_capabilities(json!("not-an-object"));
    let base = build_client_capabilities();
    assert_eq!(merge_client_capabilities(base.clone(), &plugin), base);
}

/// 请求预算的**唯一来源**是插件数据（R4）：未声明回落通用默认（15s，与前端
/// `lspRequestTimeoutMs` 同值），声明则原样采用（java/rust 声明 120s）。
///
/// 反例：请求层再硬编码一份默认值 ⇒ 同一请求两端超时不同（前端先放弃、后端仍在
/// 等，或反之），失败原因与 UI 显示对不上。
#[test]
fn request_timeout_is_plugin_data_with_generic_fallback() {
    let plain = LspPlugin::builtin("go", &["go"], "gopls", &["gopls"], None);
    assert_eq!(
        request_timeout_for(&plain),
        Duration::from_secs(15),
        "未声明的插件必须走通用默认（不是无界、不是别的数字）"
    );

    let slow = LspPlugin::builtin("java", &["java"], "jdtls", &["jdtls"], None)
        .with_request_timeout_ms(120_000);
    assert_eq!(
        request_timeout_for(&slow),
        Duration::from_secs(120),
        "冷启动慢的服务器必须由插件数据声明预算（不得按语言名分支）"
    );
}

// ── M2 会话健康度：生命周期相位 → 事件（design.md §M2）──

/// 桩会话身份（夹具参数集中在此，测试体只关心行为）。
const PROJECT: &str = "/test/project";
const LANG: &str = "rust";
const SERVER: &str = "rust-analyzer";

/// 本项目桩会话（无真实进程、无 reader）。
fn session(transport: Arc<dyn LspTransport>) -> LspSession {
    stub_session(transport, PROJECT, LANG, SERVER)
}

/// 诊断句柄（经 store 铸造 —— `begin` 是唯一创建点；用例只验证写者落账）。
fn diag() -> Arc<AttemptDiagnostics> {
    crate::lsp::attempt_diagnostics::AttemptDiagnosticsStore::new().begin("test:stub", PROJECT)
}

/// 相位与事件同源：`publish_status` 必须同时推进 lifecycle 与发出事件
/// （只做其一是"状态栏与快照不一致"的成因）。
#[test]
fn publish_status_advances_phase_and_emits_event() {
    let transport = Arc::new(RecordingTransport::default());
    let lifecycle = Lifecycle::new();

    publish_status(
        &lifecycle,
        transport.as_ref(),
        PROJECT,
        LANG,
        LspSessionStatus::Ready,
        None,
        None,
    );
    publish_status(
        &lifecycle,
        transport.as_ref(),
        PROJECT,
        LANG,
        LspSessionStatus::Ready,
        Some("running"),
        Some(40),
    );

    assert_eq!(lifecycle.status(SERVER), LspSessionStatus::Ready);
    let events = transport.take();
    assert_eq!(events.len(), 2);
    assert_eq!(events[0].0, PROJECT);
    assert_eq!(events[0].1, LANG);
    assert_eq!(events[0].2, "ready");
    assert_eq!(events[1].3.as_deref(), Some("running"));
    assert_eq!(events[1].4, Some(40));
}

/// Error 相位：事件携带写者文案，快照逐字投影同一份（capture-at-transition ——
/// 唯一构造点仍是 `crash_message`，`Lifecycle` 只落账不重建）。
#[test]
fn publish_status_error_emits_message_and_projects_it() {
    let transport = Arc::new(RecordingTransport::default());
    let lifecycle = Lifecycle::new();

    publish_status(
        &lifecycle,
        transport.as_ref(),
        PROJECT,
        LANG,
        LspSessionStatus::Error("boom".into()),
        Some("boom"),
        None,
    );

    let events = transport.take();
    assert_eq!(events.len(), 1);
    assert_eq!(events[0].2, "error");
    assert_eq!(events[0].3.as_deref(), Some("boom"));
    assert_eq!(
        lifecycle.status(SERVER),
        LspSessionStatus::Error("boom".into()),
        "快照必须与事件投影同一份写者文案"
    );
}

/// 主动关闭：置终态 + 发 `stopped`，且只发一次（幂等由状态机给出）。
#[test]
fn close_emits_stopped_once() {
    let transport = Arc::new(RecordingTransport::default());
    let session = session(Arc::clone(&transport) as Arc<dyn LspTransport>);

    assert!(session.close(), "首次关闭必须返回 true");
    assert!(!session.close(), "重复关闭不得再发 stopped");

    let events = transport.take();
    assert_eq!(events.len(), 1, "stopped 只能发一次: {events:?}");
    assert_eq!(events[0].2, "stopped");
    assert_eq!(session.snapshot().status, "stopped");
}

/// 创建失败路径（无 session 对象）：`emit_session_error` 直发 error 事件。
#[test]
fn emit_session_error_free_fn_pushes_error_event() {
    let transport = Arc::new(RecordingTransport::default());
    emit_session_error(transport.as_ref(), PROJECT, "go", "Failed to spawn gopls");
    let events = transport.take();
    assert_eq!(events.len(), 1);
    assert_eq!(events[0].1, "go");
    assert_eq!(events[0].2, "error");
    assert_eq!(events[0].3.as_deref(), Some("Failed to spawn gopls"));
    assert_eq!(events[0].4, None);
}

/// mode ⑤/⑥ 回归：reader 已退出时握手必须**快速失败**为「无响应」，不得挂死。
/// （此前 sender 留在 `pending` 里，`blocking_recv` 永久阻塞 —— 失败永不产生，
/// 事故现场更不可能自我解释。）
#[test]
fn await_init_response_fails_fast_when_reader_dead() {
    let (tx, rx) = tokio::sync::oneshot::channel::<Message>();
    let pending: Arc<Mutex<HashMap<RequestId, PendingSender>>> =
        Arc::new(Mutex::new(HashMap::new()));
    let req_id = crate::lsp::session::request::next_request_id();
    pending.lock().expect("lock").insert(req_id.clone(), tx);

    let reader: thread::JoinHandle<Result<()>> = thread::spawn(|| Ok(()));
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
    while !reader.is_finished() && std::time::Instant::now() < deadline {
        thread::yield_now();
    }
    assert!(reader.is_finished(), "模拟 reader 必须已退出");

    let error = await_init_response(
        req_id,
        rx,
        &pending,
        &reader,
        std::time::Duration::from_secs(5),
    )
    .expect_err("必须失败而非挂死");
    assert!(
        error.to_string().contains("no response received"),
        "失败原因必须指向无响应（供内联证据合成）: {error}"
    );
    assert!(
        pending.lock().expect("lock").is_empty(),
        "在途发送端必须已被摘除（否则握手会再次挂死）"
    );
}

/// T0-4（审计 channel D1 / contracts #9）：`initialize` 握手必须有 deadline。
///
/// 事故形态：服务器**活着但不答** `initialize`（jdtls 撞 `-data` 锁、OSGi 卡死）⇒
/// `blocking_recv` 只由 reader 退出解除 ⇒ `spawn_blocking` 线程与 per-key 创建门
/// 被一并永久占用 ⇒ 该 key 的**所有** LSP 命令悬挂，前端每条 invoke 永不 settle。
///
/// 判据：50ms 预算 + 服务器沉默（reader 存活）+ 无响应 ⇒ 必须在预算附近以
/// 「no response received」失败，且 pending 里那条 initialize 发送端已被摘除。
#[test]
fn await_init_response_fails_when_server_stays_silent() {
    let (tx, rx) = tokio::sync::oneshot::channel::<Message>();
    let pending: Arc<Mutex<HashMap<RequestId, PendingSender>>> =
        Arc::new(Mutex::new(HashMap::new()));
    let req_id = crate::lsp::session::request::next_request_id();
    pending.lock().expect("lock").insert(req_id.clone(), tx);

    // reader **存活**：本用例测的是「进程活着但不答」，不是「进程死了」
    // （后者由 `await_init_response_fails_fast_when_reader_dead` 覆盖）。
    let (release_tx, release_rx) = crossbeam_channel::bounded::<()>(1);
    let reader: thread::JoinHandle<Result<()>> = thread::spawn(move || {
        let _ = release_rx.recv();
        Ok(())
    });
    assert!(!reader.is_finished(), "reader 必须存活");

    let started = std::time::Instant::now();
    let error = await_init_response(
        req_id,
        rx,
        &pending,
        &reader,
        std::time::Duration::from_millis(50),
    )
    .expect_err("服务器沉默时必须失败，而不是挂死");
    let elapsed = started.elapsed();

    assert!(
        error.to_string().contains("no response received"),
        "失败原因必须沿用既有文案（装配失败路径据此合成内联证据）: {error}"
    );
    assert!(
        elapsed >= std::time::Duration::from_millis(40)
            && elapsed < std::time::Duration::from_secs(1),
        "50ms 预算必须在预算附近收口（不是立刻失败、也不是无界等待），实际 {elapsed:?}"
    );
    assert!(
        pending.lock().expect("lock").is_empty(),
        "超时后必须摘除 initialize 的发送端（否则 pending 条目泄漏、该 key 永久占用）"
    );

    drop(release_tx);
    let _ = reader.join();
}

/// 正常路径：reader 存活、响应到达 → 原样返回。
#[test]
fn await_init_response_returns_response_when_reader_alive() {
    let (tx, rx) = tokio::sync::oneshot::channel::<Message>();
    let pending: Arc<Mutex<HashMap<RequestId, PendingSender>>> =
        Arc::new(Mutex::new(HashMap::new()));
    let reader: thread::JoinHandle<Result<()>> = thread::spawn(|| Ok(()));
    // 模拟 reader 送响应（oneshot 有缓冲，先 send 后 recv 亦可）。
    tx.send(err_response("server said no")).expect("send");

    let response = await_init_response(
        crate::lsp::session::request::next_request_id(),
        rx,
        &pending,
        &reader,
        std::time::Duration::from_secs(5),
    )
    .expect("response");

    assert!(matches!(response, Message::Response(_)));
}

/// 崩溃路径（AC2：kill gopls）：运行中 reader 退出 → error + 服务器名 +
/// **证据尾部内联**（AC3）；同一条文案进该键的诊断日志，快照投影同一份字符串。
#[test]
fn on_reader_exit_emits_error_with_inlined_evidence() {
    let transport = Arc::new(RecordingTransport::default());
    let lifecycle = Lifecycle::new();
    lifecycle.set(&LspSessionStatus::Ready);
    let diagnostics = diag();
    diagnostics.push_line("error", "error: Unknown binary 'rust-analyzer'");

    assert!(on_reader_exit(
        &lifecycle,
        transport.as_ref(),
        PROJECT,
        "go",
        "gopls",
        &diagnostics,
        &std::sync::atomic::AtomicBool::new(true)
    ));

    let events = transport.take();
    assert_eq!(events.len(), 1);
    assert_eq!(events[0].2, "error");
    let message = events[0].3.as_deref().expect("error event carries message");
    assert!(
        message.contains("gopls exited unexpectedly") && message.contains("Unknown binary"),
        "崩溃文案必须内联证据尾部: {message}"
    );
    assert_eq!(
        lifecycle.status("gopls"),
        LspSessionStatus::Error(message.to_string()),
        "快照与事件必须投影同一份写者文案"
    );
    assert!(
        diagnostics
            .snapshot_logs(0, 0)
            .iter()
            .any(|entry| entry.message == message),
        "崩溃文案必须同源进该键的日志证据"
    );
}

/// 优雅关闭（close 已先落终态）：reader 退出静默，且不覆盖 stopped。
#[test]
fn on_reader_exit_silent_after_close() {
    let transport = Arc::new(RecordingTransport::default());
    let lifecycle = Lifecycle::new();
    lifecycle.set(&LspSessionStatus::Ready);
    lifecycle.close();

    assert!(!on_reader_exit(
        &lifecycle,
        transport.as_ref(),
        PROJECT,
        "go",
        "gopls",
        &diag(),
        &std::sync::atomic::AtomicBool::new(true)
    ));
    assert!(transport.take().is_empty(), "关闭后不得再发任何事件");
    assert_eq!(lifecycle.status("gopls"), LspSessionStatus::Stopped);
}

/// 幂等：同一生命周期内重复判定崩溃只发一次 error（否则前端重复弹重试提示）。
#[test]
fn on_reader_exit_is_idempotent() {
    let transport = Arc::new(RecordingTransport::default());
    let lifecycle = Lifecycle::new();
    lifecycle.set(&LspSessionStatus::Ready);
    let diagnostics = diag();

    assert!(on_reader_exit(
        &lifecycle,
        transport.as_ref(),
        PROJECT,
        "go",
        "gopls",
        &diagnostics,
        &std::sync::atomic::AtomicBool::new(true)
    ));
    assert!(
        !on_reader_exit(
            &lifecycle,
            transport.as_ref(),
            PROJECT,
            "go",
            "gopls",
            &diagnostics,
            &std::sync::atomic::AtomicBool::new(true)
        ),
        "重复退出不得再判定为崩溃"
    );
    assert_eq!(transport.take().len(), 1);
}

/// R6/D13：握手期的终态**只有一个写者**。
///
/// 事故形态（mode ⑤/⑥：服务器在握手期退出）：reader 出口判崩溃先发
/// `"<server> exited unexpectedly | stderr: …"`，manager 的装配失败分支再发
/// `"LSP initialization: no response received | server stderr: …"` ⇒ 前端收到
/// **两条**文案不同的 error、两个重试入口，`outcome` 还取决于线程写序。
///
/// 判据：握手未完成时 reader 出口**不写**终态、不发事件；本次尝试的唯一一条
/// error 由装配失败分支产生，文案与 `get_server_info().outcome` 同源。
#[test]
fn handshake_failure_reports_exactly_one_error() {
    let transport = Arc::new(RecordingTransport::default());
    let lifecycle = Lifecycle::new();
    let diagnostics = diag();
    diagnostics.push_line("error", "jdtls: workspace lock is held by another instance");
    let init_completed = std::sync::atomic::AtomicBool::new(false);

    // ① reader 出口：进程在握手期退出（此刻它还**不是**终态写者）。
    let reader_wrote_terminal = on_reader_exit(
        &lifecycle,
        transport.as_ref(),
        PROJECT,
        LANG,
        SERVER,
        &diagnostics,
        &init_completed,
    );
    assert!(
        !reader_wrote_terminal,
        "握手完成前 reader 不得写终态（否则同一故障会有两个写者 ⇒ 前端两条 error）"
    );
    assert!(
        !lifecycle.is_terminal(),
        "握手期的相位由装配失败分支落账，reader 不得抢先置终态"
    );

    // ② manager 的装配失败分支：唯一落账（这里是它在 session 侧的最接近替身）。
    let message = "LSP initialization: no response received | server stderr: jdtls: lock held";
    emit_session_error(transport.as_ref(), PROJECT, LANG, message);

    let events = transport.take();
    let errors: Vec<_> = events.iter().filter(|e| e.2 == "error").collect();
    assert_eq!(
        errors.len(),
        1,
        "握手期故障前端只能收到一条 error（多写者 = 两个重试入口 + 文案不一致）: {events:?}"
    );
    assert_eq!(
        errors[0].3.as_deref(),
        Some(message),
        "唯一一条 error 的文案必须来自本实尝试的落账点"
    );

    // ③ 握手完成后交棒：reader 仍是唯一的崩溃写者（既有语义不变）。
    let errors_before = transport.take().iter().filter(|e| e.2 == "error").count();
    init_completed.store(true, std::sync::atomic::Ordering::Release);
    assert!(
        on_reader_exit(
            &lifecycle,
            transport.as_ref(),
            PROJECT,
            LANG,
            SERVER,
            &diagnostics,
            &init_completed
        ),
        "握手完成后进程退出仍必须判为崩溃并发 error"
    );
    // 差分式（`take` 累积且不重置）：交棒后恰好**新增**一条 error。
    let errors_after = transport.take().iter().filter(|e| e.2 == "error").count();
    assert_eq!(
        errors_after,
        errors_before + 1,
        "交棒后 reader 是唯一写者（只允许新增一条 error）"
    );
}

/// 崩溃后的快照必须报 error —— 前端 LspSubscriptionBridge 的项目切换初始同步
/// 依赖它，否则会把事件驱动的 error 状态冲回 ready（design.md M2）。
#[test]
fn snapshot_reports_error_after_reader_exit() {
    let transport = Arc::new(RecordingTransport::default());
    let session = session(Arc::clone(&transport) as Arc<dyn LspTransport>);
    // reader 线程退出时会写下崩溃相位与文案（此处直接落相位，等价于那一刻）。
    session
        .lifecycle
        .on_reader_exit(&crash_message(SERVER, None));

    let info = session.snapshot();
    assert_eq!(info.status, "error");
    assert_eq!(
        info.status_message.as_deref(),
        Some("rust-analyzer exited unexpectedly")
    );
}

/// 优雅关闭后的快照必须是 stopped，**不得**因 reader 结束而报错 ——
/// 两种"线程已结束"在旧实现（轮询 is_finished）下同义，lifecycle 让它们可分。
#[test]
fn snapshot_reports_stopped_after_graceful_close() {
    let transport = Arc::new(RecordingTransport::default());
    let session = session(Arc::clone(&transport) as Arc<dyn LspTransport>);
    session.close();

    let info = session.snapshot();
    assert_eq!(info.status, "stopped");
    assert_eq!(info.status_message, None, "关闭不是错误，不得携带 message");
}

/// 刚装配完成的会话：快照为 ready，无 message。
#[test]
fn snapshot_reports_ready_for_fresh_session() {
    let transport = Arc::new(RecordingTransport::default());
    let session = session(Arc::clone(&transport) as Arc<dyn LspTransport>);

    let info = session.snapshot();
    assert_eq!(info.status, "ready");
    assert_eq!(info.status_message, None);
}

/// panic 载荷 → 可读文案（无全局 panic hook，载荷必须能被日志记录）。
#[test]
fn panic_payload_message_supports_str_and_string_payloads() {
    let s: Box<dyn std::any::Any + Send> = Box::new("static str payload");
    assert_eq!(panic_payload_message(&*s), "static str payload");
    let owned: Box<dyn std::any::Any + Send> = Box::new("owned payload".to_string());
    assert_eq!(panic_payload_message(&*owned), "owned payload");
    let opaque: Box<dyn std::any::Any + Send> = Box::new(42u32);
    assert_eq!(panic_payload_message(&*opaque), "unknown panic payload");
}

/// `shutdown` 必须是 **request**（LSP 规范：服务器响应后才允许发 `exit`）。
///
/// 事故形态（11-12 任务）：项目停用路径用 `send_notification_raw` 把 `shutdown` 当
/// notification 发 —— 服务器永远不会回，紧接着的 `exit` 等于宣告「我不等你」，jdtls 的 Eclipse
/// workspace checkpoint 遂被随后的 SIGKILL 截断，下次启动直接 `Application error`。
#[test]
fn shutdown_request_is_a_request_not_a_notification() {
    let transport = Arc::new(RecordingTransport::default());
    let (session, writer_rx) = stub_session_with_writer(
        Arc::clone(&transport) as Arc<dyn LspTransport>,
        PROJECT,
        LANG,
        SERVER,
    );

    let handle =
        thread::spawn(move || session.send_shutdown_request_bounded(Duration::from_millis(50)));

    let message = writer_rx.recv().expect("关闭序列必须向服务器发出 shutdown");
    match message {
        Message::Request(req) => {
            assert_eq!(req.method, "shutdown", "第一条报文必须是 shutdown request");
        }
        other => panic!("shutdown 不得以 notification 形式发出: {other:?}"),
    }

    let error = handle
        .join()
        .expect("join")
        .expect_err("服务器不响应时必须失败而不是挂死");
    assert!(
        error.to_string().contains("no response received"),
        "失败原因必须指向无响应: {error}"
    );
}

/// R3/D4：`shutdown` 的 id 也必须来自**唯一** allocator（不得硬编码常量）。
///
/// 反例（修复前 `RequestId::from(1000i32)`）：三套 id 生成器共用一张以 id 为键的
/// `pending` 表 ⇒ 业务自增绕回到 1000 时，shutdown 的 response 被投给业务 waiter
/// （`result` 被当成 hover 结果返回），关闭序列拿不到 ack、白等满宽限再兜底 kill。
///
/// 判据用「夹逼」：`before` 在本线程先取、`after` 在收到报文后取，任何时刻全局
/// 计数器严格单调 ⇒ `before < id < after` 成立的唯一解释就是 id 来自该 allocator
/// （其他测试线程并发取号只会拉大 `after`）。
#[test]
fn shutdown_request_id_comes_from_the_shared_allocator() {
    let transport = Arc::new(RecordingTransport::default());
    let (session, writer_rx) = stub_session_with_writer(
        Arc::clone(&transport) as Arc<dyn LspTransport>,
        PROJECT,
        LANG,
        SERVER,
    );

    let before = crate::lsp::session::request::next_request_id();
    let handle =
        thread::spawn(move || session.send_shutdown_request_bounded(Duration::from_millis(50)));
    let message = writer_rx.recv().expect("关闭序列必须向服务器发出 shutdown");
    let after = crate::lsp::session::request::next_request_id();

    let id = match message {
        Message::Request(req) => req.id,
        other => panic!("shutdown 必须以 request 形式发出: {other:?}"),
    };
    assert!(
        before < id && id < after,
        "shutdown 的 id 必须由唯一 allocator 分配，实际 {id:?} 不在 ({before:?}, {after:?}) 之间 \
             —— 硬编码常量与业务 id 共用 pending 表，绕回即互投响应"
    );

    let _ = handle.join().expect("join");
}

/// 等待**必须有界**：`spawn_blocking` 线程不是无界资源。
///
/// 服务器活着但沉默时，无界 `blocking_recv` 会永久占住线程（关闭永不收口）；
/// 超时后必须同时摘除在途发送端，否则下一个关闭会复用脏 pending。
#[test]
fn shutdown_request_wait_is_bounded_and_drops_pending() {
    let transport = Arc::new(RecordingTransport::default());
    let (session, _writer_rx) = stub_session_with_writer(
        Arc::clone(&transport) as Arc<dyn LspTransport>,
        PROJECT,
        LANG,
        SERVER,
    );
    let pending = Arc::clone(&session.pending);

    let started = std::time::Instant::now();
    let error = session
        .send_shutdown_request_bounded(Duration::from_millis(40))
        .expect_err("无响应必须失败");

    assert!(
        started.elapsed() < Duration::from_secs(2),
        "等待必须有界返回，实际 {:?}",
        started.elapsed()
    );
    assert!(
        error.to_string().contains("no response received"),
        "失败原因必须指向无响应: {error}"
    );
    assert!(
        pending.lock().expect("pending lock").is_empty(),
        "超时后在途发送端必须被摘除（否则 pending 表泄漏、下次关闭误判）"
    );
}
