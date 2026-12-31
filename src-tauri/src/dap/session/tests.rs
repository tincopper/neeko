//! DAP 会话单测。

use serde_json::json;

use super::breakpoints::unresolved_breakpoint_lines;
use super::core::DapSession;
use super::inspect::{parse_source_content, parse_stack_frames};
use crate::common::executor::factory::ExecTarget;
use crate::dap::types::MAX_SOURCE_BYTES;
use crate::AppError;

/// 快速退出的测试进程（Go `mode:exec`）：`exited` / `terminated` 事件可能早于握手
/// 收尾到达。终态必须**粘滞** —— 握手尾部的 `set_status(Running)` 与迟到的
/// `stopped` / `continued` 都不得把会话写回 live，否则 UI 永远显示 Running。
#[tokio::test]
async fn stopped_during_handshake_is_sticky_against_running_fallback() {
    use crate::dap::testing::{go_launch_config, FakeAdapter, RecordingSink};

    let adapter = FakeAdapter::start_stopped_on_configuration_done().await;
    let sink = RecordingSink::new();
    let session = DapSession::connect(
        adapter.addr(),
        sink.clone(),
        "p1".to_string(),
        "/proj".to_string(),
        ExecTarget::Local,
        go_launch_config("Go"),
        Vec::new(),
    )
    .await
    .expect("connect");

    assert_eq!(
        session.info().await.status,
        "stopped",
        "breakpoint stop must not be overwritten by handshake Running fallback"
    );
}

#[tokio::test]
async fn termination_during_handshake_is_sticky_against_later_status_updates() {
    use crate::dap::testing::{go_launch_config, FakeAdapter, RecordingSink};

    let adapter = FakeAdapter::start_terminated_on_configuration_done().await;
    let sink = RecordingSink::new();
    let session = DapSession::connect(
        adapter.addr(),
        sink.clone(),
        "p1".to_string(),
        "/proj".to_string(),
        ExecTarget::Local,
        go_launch_config("Go"),
        Vec::new(),
    )
    .await
    .expect("connect");

    assert_eq!(
        session.info().await.status,
        "terminated",
        "handshake completion must not overwrite termination to running"
    );

    adapter.emit_continued();
    adapter.emit_stopped();
    tokio::task::yield_now().await;

    assert_eq!(session.info().await.status, "terminated");
    let statuses = sink.statuses();
    let term_idx = statuses
        .iter()
        .position(|s| s == "terminated")
        .expect("terminated status emitted");
    assert!(
        statuses[term_idx..].iter().all(|s| s == "terminated"),
        "no status may follow terminated: {statuses:?}"
    );
    let kinds = sink.kinds();
    assert!(kinds.iter().any(|k| k == "terminated"));
    let kind_idx = kinds
        .iter()
        .position(|k| k == "terminated")
        .expect("terminated kind");
    assert!(
        kinds[kind_idx + 1..]
            .iter()
            .all(|k| k != "continued" && k != "stopped"),
        "late events must not emit after terminated: {kinds:?}"
    );
}

#[test]
fn unresolved_breakpoint_lines_flags_unverified_and_lineless_entries() {
    // CodeLLDB 的 pending 断点不带 `line`（`?`）；`verified` 缺失同样视为未解析。
    let body = json!({ "breakpoints": [
        { "line": 12, "verified": true },
        { "line": 1258, "verified": false },
        { "verified": false },
        { "line": 7 }
    ]});
    assert_eq!(
        unresolved_breakpoint_lines(&body),
        vec!["1258".to_string(), "?".to_string(), "7".to_string()]
    );
}

#[test]
fn unresolved_breakpoint_lines_empty_when_all_verified_or_body_malformed() {
    assert!(unresolved_breakpoint_lines(&json!({
        "breakpoints": [{ "line": 3, "verified": true }]
    }))
    .is_empty());
    // 响应体异常（缺字段 / 非数组）→ 不误报
    assert!(unresolved_breakpoint_lines(&json!({})).is_empty());
    assert!(unresolved_breakpoint_lines(&json!({ "breakpoints": "x" })).is_empty());
}

#[test]
fn parse_stack_frames_reads_source_path_name_and_reference() {
    let body = json!({ "stackFrames": [
        {
            "id": 7,
            "name": "com.demo.Foo.bar",
            "line": 12,
            "column": 3,
            "source": { "name": "Foo.java", "path": "/src/Foo.java", "sourceReference": 0 }
        },
        {
            "id": 8,
            "name": "remote.frame",
            "line": 5,
            "column": 1,
            "source": { "name": "Bar.java", "sourceReference": 42 }
        },
        { "id": 9, "name": "native", "line": 1, "column": 1 }
    ]});
    let frames = parse_stack_frames(&body);
    assert_eq!(frames.len(), 3);

    assert_eq!(frames[0].source_path.as_deref(), Some("/src/Foo.java"));
    assert_eq!(frames[0].source_name.as_deref(), Some("Foo.java"));
    // sourceReference=0 → 无虚拟源码
    assert_eq!(frames[0].source_reference, None);

    // 无 path 但有引用 → 虚拟源码
    assert_eq!(frames[1].source_path, None);
    assert_eq!(frames[1].source_name.as_deref(), Some("Bar.java"));
    assert_eq!(frames[1].source_reference, Some(42));

    // 无 source 字段 → 全空，不 panic
    assert_eq!(frames[2].source_path, None);
    assert_eq!(frames[2].source_name, None);
    assert_eq!(frames[2].source_reference, None);
}

#[test]
fn parse_source_content_reads_text_and_missing_content_yields_empty() {
    assert_eq!(
        parse_source_content(&json!({ "content": "class A {}" })).expect("content"),
        "class A {}"
    );
    // 适配器未回 content → 空串（不 panic）
    assert_eq!(parse_source_content(&json!({})).expect("empty"), "");
}

#[test]
fn parse_source_content_rejects_over_limit_instead_of_truncating() {
    // 夹具尺寸：`MAX_SOURCE_BYTES` 是 u64，测试按 usize 使用（单次转换，三处复用）。
    let limit = usize::try_from(MAX_SOURCE_BYTES).expect("source limit fits usize");
    let over = "x".repeat(limit + 1);
    assert!(matches!(
        parse_source_content(&json!({ "content": over })),
        Err(AppError::Dap(_))
    ));
    // 恰好等于上限 → 放行（边界）
    let exact = "x".repeat(limit);
    assert_eq!(
        parse_source_content(&json!({ "content": exact }))
            .expect("exact limit")
            .len(),
        limit
    );
}

#[test]
fn parse_stack_frames_rejects_non_positive_reference_and_bad_body() {
    let body = json!({ "stackFrames": [
        { "id": 1, "name": "a", "source": { "sourceReference": -3 } },
        { "id": 2, "name": "b", "source": { "sourceReference": "x" } }
    ]});
    let frames = parse_stack_frames(&body);
    assert_eq!(frames[0].source_reference, None);
    assert_eq!(frames[1].source_reference, None);
    // 缺字段 / 非数组 → 空列表（不 panic）
    assert!(parse_stack_frames(&json!({})).is_empty());
    assert!(parse_stack_frames(&json!({ "stackFrames": "x" })).is_empty());
}
