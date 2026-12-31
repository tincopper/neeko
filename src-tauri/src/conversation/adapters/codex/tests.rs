//! Codex 适配器单测。
//!
//! 生产码分散在 [`super::adapter`] / [`super::messages`] / [`super::titles`]；测试用到的
//! 模块私有常量与缓存以 `pub(super)` 对测试可见。

use std::path::{Path, PathBuf};

use super::adapter::CodexAdapter;
use super::titles::{CODEX_SESSION_INDEX_FILE, SESSION_INDEX_TITLE_CACHE};
use crate::conversation::adapter::AgentSessionAdapter;
use crate::conversation::types::MessageBlock;
use tempfile::TempDir;

/// Legacy fixture (turn_context + delta) — still supported.
fn create_legacy_codex_fixture(dir: &TempDir, name: &str) -> PathBuf {
    let path = dir.path().join(name);
    let mut content = String::new();
    content.push_str(
        r#"{"type":"session_meta","timestamp":"2025-01-15T10:00:00Z","payload":{"title":"Fix login bug","cwd":"/projects/test","started_at":"2025-01-15T10:00:00Z"}}"#,
    );
    content.push('\n');
    content.push_str(
        r#"{"type":"turn_context","timestamp":"2025-01-15T10:00:01Z","payload":{"transcript":"Can you help me fix the login issue?"}}"#,
    );
    content.push('\n');
    content.push_str(
        r#"{"type":"response_item","timestamp":"2025-01-15T10:00:02Z","payload":{"type":"message","delta":"I see the issue. The auth token validation is missing a null check."}}"#,
    );
    content.push('\n');
    content.push_str(
        r#"{"type":"turn_context","timestamp":"2025-01-15T10:00:03Z","payload":{"transcript":"Where should I add it?"}}"#,
    );
    content.push('\n');
    content.push_str(
        r#"{"type":"response_item","timestamp":"2025-01-15T10:00:04Z","payload":{"type":"message","delta":"In the middleware file, around line 45."}}"#,
    );
    content.push('\n');
    std::fs::write(&path, content).expect("Failed to write fixture");
    path
}

/// Current Codex rollout format (2026).
/// Uses `r##"..."##` so embedded `"#` (e.g. AGENTS.md headings) do not end the raw string.
fn create_modern_codex_fixture(dir: &TempDir, name: &str) -> PathBuf {
    let path = dir.path().join(name);
    let content = r##"
{"timestamp":"2026-07-16T03:09:03.825Z","type":"session_meta","payload":{"session_id":"019f68e6-1a7f-75e0-8765-84171499aa7b","id":"019f68e6-1a7f-75e0-8765-84171499aa7b","timestamp":"2026-07-16T03:08:58.383Z","cwd":"/Users/tomgs/RustroverProjects/neeko","originator":"codex-tui"}}
{"timestamp":"2026-07-16T03:09:03.828Z","type":"response_item","payload":{"type":"message","role":"developer","content":[{"type":"input_text","text":"<permissions instructions>\nSandbox"}]}}
{"timestamp":"2026-07-16T03:09:03.828Z","type":"response_item","payload":{"type":"message","role":"user","content":[{"type":"input_text","text":"# AGENTS.md instructions for /Users/tomgs/RustroverProjects/neeko\n\n<INSTRUCTIONS>\n# Repository Guidelines"}]}}
{"timestamp":"2026-07-16T03:09:03.828Z","type":"turn_context","payload":{"turn_id":"t1","cwd":"/Users/tomgs/RustroverProjects/neeko","model":"gpt-5.3"}}
{"timestamp":"2026-07-16T03:09:04.058Z","type":"response_item","payload":{"type":"message","role":"user","content":[{"type":"input_text","text":"analyze wsl local ssh project unification"}]}}
{"timestamp":"2026-07-16T03:09:04.059Z","type":"event_msg","payload":{"type":"user_message","message":"analyze wsl local ssh project unification","images":[]}}
{"timestamp":"2026-07-16T03:09:10.000Z","type":"response_item","payload":{"type":"message","role":"assistant","content":[{"type":"output_text","text":"Check the Project abstraction layer first."}]}}
{"timestamp":"2026-07-16T03:09:11.000Z","type":"response_item","payload":{"type":"function_call","name":"exec_command","call_id":"call_1","arguments":"{\"cmd\":\"ls\"}"}}
{"timestamp":"2026-07-16T03:09:12.000Z","type":"response_item","payload":{"type":"function_call_output","call_id":"call_1","output":"src\nsrc-tauri\n"}}
{"timestamp":"2026-07-16T03:09:13.000Z","type":"event_msg","payload":{"type":"agent_message","message":"Project unification looks complete."}}
"##;
    std::fs::write(&path, content.trim_start()).expect("Failed to write modern fixture");
    path
}

#[test]
fn should_parse_meta_legacy() {
    let dir = TempDir::new().unwrap();
    let path = create_legacy_codex_fixture(
        &dir,
        "rollout-2025-01-15T10-00-00-123e4567-e89b-12d3-a456-426614174000.jsonl",
    );
    let meta = CodexAdapter.parse_meta(&path).unwrap();
    assert_eq!(
        meta.native_session_id,
        "123e4567-e89b-12d3-a456-426614174000"
    );
    assert_eq!(meta.title.as_deref(), Some("Fix login bug"));
    // 徽标必须等于正文视图条数（列表与详情同一口径）
    assert_eq!(
        meta.message_count as usize,
        CodexAdapter.parse_messages(&path).unwrap().len()
    );
    assert!(meta
        .recent_messages
        .iter()
        .any(|(_, t)| t.contains("login")));
    assert_eq!(meta.project_path.as_deref(), Some("/projects/test"));
}

#[test]
fn should_parse_messages_legacy() {
    let dir = TempDir::new().unwrap();
    let path = create_legacy_codex_fixture(&dir, "rollout-2025-01-15T10-00-00-test-uuid.jsonl");
    let messages = CodexAdapter.parse_messages(&path).unwrap();
    assert_eq!(messages.len(), 4);
    assert_eq!(messages[0].role, "user");
    assert_eq!(messages[0].content, "Can you help me fix the login issue?");
    assert_eq!(messages[1].role, "assistant");
    assert!(messages[1].content.contains("auth token"));
}

#[test]
fn should_parse_meta_modern_format() {
    let dir = TempDir::new().unwrap();
    let path = create_modern_codex_fixture(
        &dir,
        "rollout-2026-07-16T11-08-58-019f68e6-1a7f-75e0-8765-84171499aa7b.jsonl",
    );
    let meta = CodexAdapter.parse_meta(&path).unwrap();
    assert_eq!(
        meta.native_session_id,
        "019f68e6-1a7f-75e0-8765-84171499aa7b"
    );
    assert_eq!(
        meta.project_path.as_deref(),
        Some("/Users/tomgs/RustroverProjects/neeko")
    );
    // First real user prompt, not AGENTS.md
    assert!(
        meta.first_user_message
            .as_ref()
            .is_some_and(|s| s.contains("wsl")),
        "first_user={:?}",
        meta.first_user_message
    );
    assert!(
        meta.message_count >= 2,
        "message_count={}",
        meta.message_count
    );
    assert!(meta
        .recent_messages
        .iter()
        .any(|(r, t)| r == "assistant" && t.contains("Project")));
}

#[test]
fn should_parse_messages_modern_format() {
    let dir = TempDir::new().unwrap();
    let path = create_modern_codex_fixture(
        &dir,
        "rollout-2026-07-16T11-08-58-019f68e6-1a7f-75e0-8765-84171499aa7b.jsonl",
    );
    let messages = CodexAdapter.parse_messages(&path).unwrap();
    assert!(
        !messages.is_empty(),
        "modern codex must surface chat messages"
    );
    let user = messages.iter().find(|m| m.role == "user");
    assert!(user.is_some());
    assert!(user.unwrap().content.contains("wsl"));
    // AGENTS.md injection filtered
    assert!(!messages.iter().any(|m| m.content.contains("AGENTS.md")));
    let assistant = messages.iter().find(|m| {
        m.role == "assistant"
            && m.blocks
                .iter()
                .any(|b| matches!(b, MessageBlock::Text { .. }))
    });
    assert!(assistant.is_some());
    // tool blocks present
    assert!(messages.iter().any(|m| m
        .blocks
        .iter()
        .any(|b| matches!(b, MessageBlock::ToolUse { .. }))));
}

#[test]
fn should_extract_session_id() {
    let path = Path::new("rollout-2025-01-15T10-00-00-123e4567-e89b-12d3-a456-426614174000.jsonl");
    let id = CodexAdapter.extract_session_id(path);
    assert_eq!(id, Some("123e4567-e89b-12d3-a456-426614174000".to_string()));
}

#[test]
fn should_extract_session_id_none_for_non_matching() {
    let path = Path::new("other-file.jsonl");
    let id = CodexAdapter.extract_session_id(path);
    assert!(id.is_none());
}

/// **`--force` 是必需项**（2026-10-30 实测，原话来自 CLI）：
/// `cannot confirm session deletion without an interactive terminal;
///  rerun with --force and a session UUID`。
///
/// 我们是 headless 调用（没有 TTY 可供确认，确认由 Neeko 的对话框负责），
/// 少这个旗标 ⇒ 每条 codex 会话都删不掉，且错误只在用户点击时才暴露。
///
/// 变异验证：删掉 `--force` → 本用例红。
#[test]
fn delete_command_forces_non_interactive_deletion() {
    let argv = CodexAdapter
        .delete_command(
            "01a14431-5037-7e80-8342-361304911df2",
            None,
            Path::new("/home/u/.codex/sessions/2026/10/16/rollout-x.jsonl"),
        )
        .expect("codex is Native");
    // 逐位断言而不是整体 `assert_eq!(argv, vec![...])`：整体比较的**字面量形状**
    // 与实现相同，删掉实现里的那一行时测试里的期望值会被同样的改动顺手删掉 ——
    // 变异测试就失效了（本用例第一版正是这样假绿）。逐位断言会让「少一个参数」
    // 直接越界 panic。
    assert_eq!(argv.len(), 4, "{argv:?}");
    assert_eq!(argv[0], "codex");
    assert_eq!(argv[1], "delete");
    assert_eq!(
        argv[2], "--force",
        "--force 必须出现在位置参数之前，否则 codex 在非交互环境拒绝删除"
    );
    assert_eq!(argv[3], "01a14431-5037-7e80-8342-361304911df2");
}

#[test]
fn should_return_resume_command() {
    let cmd = CodexAdapter.resume_command("test-uuid", "/projects/test");
    assert_eq!(
        cmd,
        Some(vec!["resume".to_string(), "test-uuid".to_string()])
    );
}

#[test]
fn should_handle_empty_file() {
    let dir = TempDir::new().unwrap();
    let path = dir.path().join("rollout-empty.jsonl");
    std::fs::write(&path, "").expect("Failed to write");
    let result = CodexAdapter.parse_meta(&path);
    assert!(result.is_err());
}

#[test]
fn should_parse_real_home_session_if_present() {
    let home = dirs::home_dir().expect("home");
    let root = home.join(".codex").join("sessions");
    if !root.is_dir() {
        return;
    }
    // Prefer the known modern session when present; otherwise any rollout.
    let preferred = root
        .join("2026/07/23/rollout-2026-07-23T21-26-01-019f8f27-8d73-7dd3-aa3c-b5bf01ca1b6f.jsonl");
    let path = if preferred.is_file() {
        preferred
    } else {
        let mut found = None;
        for entry in walkdir::WalkDir::new(&root)
            .into_iter()
            .filter_map(|e| e.ok())
        {
            let p = entry.path();
            if p.is_file()
                && p.file_name()
                    .and_then(|s| s.to_str())
                    .is_some_and(|n| n.starts_with("rollout-") && n.ends_with(".jsonl"))
            {
                found = Some(p.to_path_buf());
                break;
            }
        }
        let Some(p) = found else {
            return;
        };
        p
    };
    let meta = CodexAdapter
        .parse_meta(&path)
        .unwrap_or_else(|e| panic!("parse_meta real {}: {e}", path.display()));
    assert!(!meta.native_session_id.is_empty());
    let messages = CodexAdapter
        .parse_messages(&path)
        .unwrap_or_else(|e| panic!("parse_messages real {}: {e}", path.display()));
    // Real sessions may be short; at least parse without empty forced if file has user content
    // Soft assert: if file is large, expect messages
    if std::fs::metadata(&path).map(|m| m.len()).unwrap_or(0) > 2000 {
        assert!(
            !messages.is_empty(),
            "large real codex session should yield messages: {}",
            path.display()
        );
        // Injections must not surface as chat
        assert!(!messages.iter().any(|m| m.content.contains("AGENTS.md")));
        assert!(!messages
            .iter()
            .any(|m| m.content.to_ascii_lowercase().contains("<permissions")));
    }
}

#[test]
fn should_lookup_title_from_session_index_when_meta_has_none() {
    let codex_home = TempDir::new().unwrap();
    let sessions = codex_home
        .path()
        .join("sessions")
        .join("2026")
        .join("07")
        .join("23");
    std::fs::create_dir_all(&sessions).unwrap();

    let session_id = "019f8f27-8d73-7dd3-aa3c-b5bf01ca1b6f";
    let rollout_name = format!("rollout-2026-07-23T21-26-01-{session_id}.jsonl");
    let path = sessions.join(&rollout_name);

    // Modern rollout without title / thread_name in session_meta
    let content = format!(
        r##"{{"timestamp":"2026-07-23T13:26:01.000Z","type":"session_meta","payload":{{"session_id":"{session_id}","id":"{session_id}","timestamp":"2026-07-23T13:26:01.000Z","cwd":"/tmp/proj","originator":"codex-tui"}}}}
{{"timestamp":"2026-07-23T13:26:02.000Z","type":"response_item","payload":{{"type":"message","role":"user","content":[{{"type":"input_text","text":"hello from fixture"}}]}}}}
"##
    );
    std::fs::write(&path, content).unwrap();

    // Orca-aligned index: id → thread_name
    let index_line = serde_json::json!({
        "id": session_id,
        "thread_name": "Indexed Codex resume picker title"
    });
    std::fs::write(
        codex_home.path().join(CODEX_SESSION_INDEX_FILE),
        format!("{index_line}\n"),
    )
    .unwrap();

    // Clear cache so this fixture path is not polluted by prior tests
    *SESSION_INDEX_TITLE_CACHE
        .lock()
        .expect("infallible: session index title cache") = None;

    let meta = CodexAdapter.parse_meta(&path).unwrap();
    assert_eq!(meta.native_session_id, session_id);
    assert_eq!(
        meta.title.as_deref(),
        Some("Indexed Codex resume picker title")
    );
}

#[test]
fn should_prefer_meta_title_over_session_index() {
    let codex_home = TempDir::new().unwrap();
    let sessions = codex_home.path().join("sessions").join("2026").join("01");
    std::fs::create_dir_all(&sessions).unwrap();
    let session_id = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
    let path = sessions.join(format!("rollout-2026-01-01T00-00-00-{session_id}.jsonl"));
    let content = format!(
        r#"{{"type":"session_meta","timestamp":"2026-01-01T00:00:00Z","payload":{{"id":"{session_id}","session_id":"{session_id}","title":"Meta wins","cwd":"/p"}}}}
{{"type":"response_item","timestamp":"2026-01-01T00:00:01Z","payload":{{"type":"message","role":"user","content":[{{"type":"input_text","text":"hi"}}]}}}}
"#
    );
    std::fs::write(&path, content).unwrap();
    std::fs::write(
        codex_home.path().join(CODEX_SESSION_INDEX_FILE),
        format!(
            r#"{{"id":"{session_id}","thread_name":"Index should not win"}}
"#
        ),
    )
    .unwrap();
    *SESSION_INDEX_TITLE_CACHE
        .lock()
        .expect("infallible: session index title cache") = None;

    let meta = CodexAdapter.parse_meta(&path).unwrap();
    assert_eq!(meta.title.as_deref(), Some("Meta wins"));
}

#[test]
fn should_skip_worker_subagent_session() {
    let dir = TempDir::new().unwrap();
    let path = dir
        .path()
        .join("rollout-2026-07-16T11-08-58-019f68e6-1a7f-75e0-8765-84171499aa7b.jsonl");
    let content = r#"{"type":"session_meta","timestamp":"2026-07-16T03:09:03.825Z","payload":{"session_id":"019f68e6-1a7f-75e0-8765-84171499aa7b","id":"019f68e6-1a7f-75e0-8765-84171499aa7b","cwd":"/tmp","source":{"subagent":{"id":"worker-1"}}}}
{"type":"response_item","timestamp":"2026-07-16T03:09:04.000Z","payload":{"type":"message","role":"user","content":[{"type":"input_text","text":"worker task"}]}}
"#;
    std::fs::write(&path, content).unwrap();
    let err = CodexAdapter.parse_meta(&path).unwrap_err();
    let msg = err.to_string();
    assert!(
        msg.starts_with("skip:"),
        "worker sessions must bail with skip: prefix, got {msg}"
    );
}

#[test]
fn should_return_none_when_session_index_missing() {
    let codex_home = TempDir::new().unwrap();
    let sessions = codex_home.path().join("sessions");
    std::fs::create_dir_all(&sessions).unwrap();
    let path =
        sessions.join("rollout-2026-07-23T21-26-01-019f8f27-8d73-7dd3-aa3c-b5bf01ca1b6f.jsonl");
    std::fs::write(
        &path,
        r#"{"type":"session_meta","timestamp":"2026-07-23T13:26:01Z","payload":{"id":"019f8f27-8d73-7dd3-aa3c-b5bf01ca1b6f","session_id":"019f8f27-8d73-7dd3-aa3c-b5bf01ca1b6f","cwd":"/p"}}
{"type":"response_item","timestamp":"2026-07-23T13:26:02Z","payload":{"type":"message","role":"user","content":[{"type":"input_text","text":"no index"}]}}
"#,
    )
    .unwrap();
    *SESSION_INDEX_TITLE_CACHE
        .lock()
        .expect("infallible: session index title cache") = None;

    let meta = CodexAdapter.parse_meta(&path).unwrap();
    assert!(meta.title.is_none());
    assert!(meta
        .first_user_message
        .as_ref()
        .is_some_and(|s| s.contains("no index")));
}
