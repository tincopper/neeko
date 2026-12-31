//! Reasonix 适配器单测。
//!
//! 生产码分散在 [`super::adapter`] / [`super::messages`] / [`super::paths`] /
//! [`super::transcript`]。

use std::path::{Path, PathBuf};

use anyhow::Result;
use tempfile::TempDir;

use super::adapter::ReasonixAdapter;
use super::is_main_reasonix_session;
use super::paths::meta_path_for;
use super::transcript::extract_human_user_prompt;
use crate::conversation::adapter::{AgentSessionAdapter, ParsedMessage, ParsedMeta};
use crate::conversation::types::MessageBlock;

fn write_session(root: &Path) -> PathBuf {
    let sessions = root
        .join("-Users-tomgs-RustroverProjects-neeko")
        .join("sessions");
    std::fs::create_dir_all(&sessions).unwrap();
    let jsonl = sessions.join("20260711-101052.014171000-deepseek-v4-flash.jsonl");
    std::fs::write(
        &jsonl,
        r##"{"role":"system","content":"You are Reasonix"}
{"role":"user","content":"<reasoning-language>\nuse zh\n</reasoning-language>\n\n<response-language>\nuse zh\n</response-language>\n\n[Plan mode — planning only.]\n\nLocal WSL SSH command trait abstraction design please"}
{"role":"assistant","content":"I'll survey the codebase first.","reasoning_content":"Need to explore exec paths","tool_calls":[{"id":"call_1","name":"explore","arguments":"{\"task\":\"find Command usage\"}"}]}
{"role":"tool","tool_call_id":"call_1","name":"explore","content":"blocked: explore is not available in plan mode"}
{"role":"assistant","content":"Here is the plan.","reasoning_content":null}
"##,
    )
    .unwrap();
    std::fs::write(
        meta_path_for(&jsonl),
        r#"{
  "id": "20260711-101052.014171000-deepseek-v4-flash",
  "created_at": "2026-07-11T10:12:19.208405Z",
  "updated_at": "2026-07-11T10:12:19.636553Z",
  "model": "deepseek-flash/deepseek-v4-flash",
  "turns": 1,
  "preview": "hello"
}"#,
    )
    .unwrap();
    // noise files
    std::fs::write(
        sessions.join("20260711-101052.014171000-deepseek-v4-flash.events.jsonl"),
        "{}\n",
    )
    .unwrap();
    std::fs::write(
        sessions.join("20260711-101052.014171000-deepseek-v4-flash-recovery-abc.jsonl"),
        "{}\n",
    )
    .unwrap();
    jsonl
}

#[test]
fn should_detect_main_session_only() {
    let main = PathBuf::from(
        "/home/u/.reasonix/projects/-Users-x/sessions/20260711-deepseek-v4-flash.jsonl",
    );
    let events = PathBuf::from(
        "/home/u/.reasonix/projects/-Users-x/sessions/20260711-deepseek-v4-flash.events.jsonl",
    );
    let recovery =
        PathBuf::from("/home/u/.reasonix/projects/-Users-x/sessions/20260711-recovery-abc.jsonl");
    let sub = PathBuf::from("/home/u/.reasonix/sessions/subagents/sa_20260713.jsonl");
    assert!(is_main_reasonix_session(&main));
    assert!(!is_main_reasonix_session(&events));
    assert!(!is_main_reasonix_session(&recovery));
    assert!(!is_main_reasonix_session(&sub));
}

#[test]
fn should_strip_harness_from_user_prompt() {
    let raw = "<reasoning-language>\nzh\n</reasoning-language>\n\n<response-language>\nzh\n</response-language>\n\n[Plan mode — planning only.]\n\nPlease design a Command trait";
    let human = extract_human_user_prompt(raw);
    assert!(human.contains("Command trait"));
    assert!(!human.contains("reasoning-language"));
}

#[test]
fn should_parse_meta_and_messages_with_tools() {
    let dir = TempDir::new().unwrap();
    let path = write_session(dir.path());
    let meta = ReasonixAdapter.parse_meta(&path).unwrap();
    assert_eq!(
        meta.native_session_id,
        "20260711-101052.014171000-deepseek-v4-flash"
    );
    // meta.preview still used as title when present
    assert_eq!(meta.title.as_deref(), Some("hello"));
    assert!(
        meta.first_user_message
            .as_ref()
            .is_some_and(|s| s.to_ascii_lowercase().contains("command trait")),
        "first_user={:?}",
        meta.first_user_message
    );

    let messages = ReasonixAdapter.parse_messages(&path).unwrap();
    assert!(
        messages.len() >= 3,
        "expected user + assistants + tool, got {}",
        messages.len()
    );
    assert_eq!(messages[0].role, "user");
    assert!(messages[0]
        .content
        .to_ascii_lowercase()
        .contains("command trait"));
    assert!(!messages[0].content.contains("reasoning-language"));

    // Tool result present as ToolResult block
    assert!(messages.iter().any(|m| m
        .blocks
        .iter()
        .any(|b| matches!(b, MessageBlock::ToolResult { .. }))));
    // Tool use with name "explore"
    assert!(messages.iter().any(|m| m.blocks.iter().any(|b| matches!(
        b,
        MessageBlock::ToolUse { name, .. } if name == "explore"
    ))));
    // Final assistant text
    assert!(messages
        .iter()
        .any(|m| m.role == "assistant" && m.content.contains("plan")));
}

/// Multi-turn sessions keep a stub main jsonl; full history is in `*.events.jsonl`.
#[test]
fn should_prefer_events_log_when_richer_than_main_jsonl() {
    let dir = TempDir::new().unwrap();
    let sessions = dir
        .path()
        .join("-Users-tomgs-RustroverProjects-neeko")
        .join("sessions");
    std::fs::create_dir_all(&sessions).unwrap();
    let jsonl = sessions.join("20260712-session.jsonl");
    // Stub main file (what user saw as nearly empty detail)
    std::fs::write(
        &jsonl,
        r##"{"role":"system","content":"You are Reasonix"}
{"role":"user","content":"<response-language>\nzh\n</response-language>\n\n分析当前gitpush不支持登陆的问题"}
{"role":"assistant","content":null,"reasoning_content":"thinking…","tool_calls":[{"id":"c1","name":"explore","arguments":"{}"}]}
"##,
    )
    .unwrap();
    // Full event log with later assistant analysis text
    let events = sessions.join("20260712-session.events.jsonl");
    std::fs::write(
        &events,
        r##"{"schema_version":1,"type":"replace","revision":1,"messages":[{"role":"system","content":"You are Reasonix"},{"role":"user","content":"<response-language>\nzh\n</response-language>\n\n分析当前gitpush不支持登陆的问题"},{"role":"assistant","content":null,"reasoning_content":"thinking…","tool_calls":[{"id":"c1","name":"explore","arguments":"{}"}]},{"role":"tool","tool_call_id":"c1","name":"explore","content":"found transport.rs"}]}
{"schema_version":1,"type":"append","revision":2,"messages":[{"role":"assistant","content":"现在我已经获得了完整的上下文。让我来做一个全面的分析报告。\n\n## Git Push 登录问题完整分析\n\n根因是 credentials。","reasoning_content":null}]}
"##,
    )
    .unwrap();

    let messages = ReasonixAdapter.parse_messages(&jsonl).unwrap();
    assert!(
        messages.len() >= 4,
        "events should expand stub session, got {} msgs: {:?}",
        messages.len(),
        messages
            .iter()
            .map(|m| (
                m.role.as_str(),
                m.content.chars().take(40).collect::<String>()
            ))
            .collect::<Vec<_>>()
    );
    assert!(
        messages
            .iter()
            .any(|m| m.content.contains("Git Push") || m.content.contains("分析报告")),
        "expected final analysis text from events log"
    );
    let meta = ReasonixAdapter.parse_meta(&jsonl).unwrap();
    assert!(
        meta.message_count >= 4,
        "message_count should reflect events, got {}",
        meta.message_count
    );
    // 徽标必须等于正文视图条数（meta.turns 与 events 行数都会偏）
    assert_eq!(
        meta.message_count as usize,
        ReasonixAdapter.parse_messages(&jsonl).unwrap().len()
    );
}

#[test]
fn should_resume_interactive_with_file_path_and_dir() {
    let path = PathBuf::from("/Users/tomgs/.reasonix/projects/-Users-x/sessions/sess.jsonl");
    let cmd = ReasonixAdapter
        .resume_command_for_file("sess-id", "/Users/tomgs/proj", &path)
        .expect("resume");
    // pflag requires `--resume=<value>` form (NoOptDefVal, not space-separated).
    assert_eq!(
        cmd,
        vec![
            "--dir".to_string(),
            "/Users/tomgs/proj".to_string(),
            format!("--resume={}", path.to_string_lossy()),
        ]
    );
}

#[test]
fn should_resume_with_session_id_when_no_file() {
    let cmd = ReasonixAdapter
        .resume_command("20260711-101052.014171000-deepseek-v4-flash", "/p")
        .expect("resume");
    // pflag requires `--resume=<value>` form.
    assert_eq!(
        cmd,
        vec![
            "--dir".to_string(),
            "/p".to_string(),
            "--resume=20260711-101052.014171000-deepseek-v4-flash".to_string(),
        ]
    );
}

#[test]
fn should_scan_only_main_via_manager() {
    use crate::conversation::manager::ConversationManager;

    let dir = TempDir::new().unwrap();
    write_session(dir.path());

    struct RootRx {
        root: PathBuf,
    }
    impl AgentSessionAdapter for RootRx {
        fn agent_id(&self) -> &str {
            "reasonix"
        }
        fn session_root(&self) -> PathBuf {
            self.root.clone()
        }
        fn file_pattern(&self) -> &str {
            ReasonixAdapter.file_pattern()
        }
        fn parse_meta(&self, p: &Path) -> Result<ParsedMeta> {
            ReasonixAdapter.parse_meta(p)
        }
        fn parse_messages(&self, p: &Path) -> Result<Vec<ParsedMessage>> {
            ReasonixAdapter.parse_messages(p)
        }
        fn extract_session_id(&self, p: &Path) -> Option<String> {
            ReasonixAdapter.extract_session_id(p)
        }
        fn resume_command(&self, id: &str, pp: &str) -> Option<Vec<String>> {
            ReasonixAdapter.resume_command(id, pp)
        }
        fn resume_command_for_file(&self, id: &str, pp: &str, fp: &Path) -> Option<Vec<String>> {
            ReasonixAdapter.resume_command_for_file(id, pp, fp)
        }
    }

    let manager = ConversationManager::new(vec![Box::new(RootRx {
        root: dir.path().to_path_buf(),
    })]);
    let reports = manager.scan_all(None).unwrap();
    assert_eq!(
        reports[0].sessions_found, 1,
        "noise events/recovery must not count; errors={:?}",
        reports[0].errors
    );

    let list = manager
        .list(crate::conversation::manager::ListScope::All, None)
        .unwrap();
    assert_eq!(list.len(), 1);
    let msgs = manager.get_messages(&list[0].id).unwrap();
    assert!(
        !msgs.is_empty(),
        "detail view must show messages for reasonix session"
    );

    let resume = manager
        .get_resume_command(&list[0].id)
        .unwrap()
        .expect("resume");
    // Interactive: reasonix [--dir …] --resume=<path|id> — not `run --resume`
    // pflag's NoOptDefVal requires `--resume=<value>` form.
    assert_eq!(resume[0], "--dir");
    assert!(
        resume.iter().any(|a| a.starts_with("--resume=")),
        "expected --resume=<value>, got {resume:?}"
    );
    assert!(
        !resume.iter().any(|a| a == "run"),
        "History resume must not use one-shot run mode: {resume:?}"
    );
    assert!(
        resume
            .iter()
            .any(|a| a.contains(".jsonl") || a.contains("deepseek")),
        "resume query should be path or session id, got {resume:?}"
    );
}

#[test]
fn should_parse_real_home_session_if_present() {
    let home = dirs::home_dir().expect("home");
    let root = home.join(".reasonix").join("projects");
    if !root.is_dir() {
        return;
    }
    let mut found = None;
    for entry in walkdir::WalkDir::new(&root)
        .into_iter()
        .filter_map(|e| e.ok())
    {
        let p = entry.path();
        if p.is_file()
            && is_main_reasonix_session(p)
            && std::fs::metadata(p).map(|m| m.len()).unwrap_or(0) > 5000
        {
            found = Some(p.to_path_buf());
            break;
        }
    }
    let Some(path) = found else {
        return;
    };
    let messages = ReasonixAdapter
        .parse_messages(&path)
        .unwrap_or_else(|e| panic!("parse_messages {}: {e}", path.display()));
    assert!(
        !messages.is_empty(),
        "real reasonix session should yield messages: {}",
        path.display()
    );
    assert!(
        messages.iter().any(|m| m.role == "user"),
        "expected a user message"
    );
}
