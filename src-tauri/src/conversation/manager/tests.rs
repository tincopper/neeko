//! `ConversationManager` 的回归测试。
//!
//! 生产码分散在 [`super::core`] / [`super::scan`] / [`super::glob`] / [`super::listing`] /
//! [`super::transcript`] / [`super::resume`] / [`super::delete`]，所以这里除了 `use super::*`
//! 还要显式取用**模块私有**的纯函数（`pub(super)`）。

use anyhow::{Context, Result};

use super::core::{meta_effective_title_with_source, parse_conversation_id};
use super::delete::stderr_tail;
use super::glob::{normalize_file_pattern, pattern_to_regex};
use super::scan::build_conversation_meta;
use super::transcript::{
    page_end, page_start_from_end, summarize_transcript, tool_call_summary, MAX_TOOL_CALL_REFS,
    MESSAGE_PAGE_BYTE_BUDGET, MESSAGE_PAGE_MAX_ITEMS,
};
use super::*;
use crate::common::agent::title::{TitleCandidate, TitleSource};
use crate::common::git::{PathAlphabet, ProjectScope, UnitScope};
use crate::conversation::adapter::{
    AgentSessionAdapter, ParsedMessage, ParsedMeta, SessionDeleteSupport,
};
use crate::conversation::adapters::saturating_count;
use crate::conversation::types::{ConversationMessage, ConversationMeta};
use crate::AppError;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use tempfile::TempDir;

/// 用于测试的内存适配器，从 JSONL fixture 文件中读取数据
struct TestAdapter {
    agent_id: String,
    root: PathBuf,
    file_pattern: String,
    /// 解析次数（验证分页复用缓存、文件变动时失效）
    parse_calls: std::sync::Arc<std::sync::atomic::AtomicUsize>,
    /// 删除能力（真实 adapter 由各自存储形态决定，这里是夹具开关）
    delete: TestDelete,
}

/// 夹具的删除能力形态。
#[derive(Clone, Debug)]
enum TestDelete {
    /// 默认（不表态）
    Default,
    /// 单文件存储
    Storage,
    /// 单文件 + 兄弟文件（后缀列表，如 `.events.jsonl`）
    StorageWithSiblings(Vec<&'static str>),
    /// 委派 CLI（完整 argv）
    Native(Vec<String>),
}

impl TestAdapter {
    fn new(agent_id: &str, root: PathBuf) -> Self {
        Self {
            agent_id: agent_id.to_string(),
            root,
            file_pattern: "*.jsonl".to_string(),
            parse_calls: std::sync::Arc::new(std::sync::atomic::AtomicUsize::new(0)),
            delete: TestDelete::Default,
        }
    }

    fn with_delete(mut self, delete: TestDelete) -> Self {
        self.delete = delete;
        self
    }

    fn counting(mut self, counter: std::sync::Arc<std::sync::atomic::AtomicUsize>) -> Self {
        self.parse_calls = counter;
        self
    }

    fn read_jsonl_entries(path: &Path) -> Result<Vec<serde_json::Value>> {
        let content = std::fs::read_to_string(path)?;
        let mut entries = Vec::new();
        for line in content.lines() {
            let trimmed = line.trim();
            if trimmed.is_empty() {
                continue;
            }
            let value: serde_json::Value =
                serde_json::from_str(trimmed).context("Failed to parse JSONL line")?;
            entries.push(value);
        }
        Ok(entries)
    }
}

impl AgentSessionAdapter for TestAdapter {
    fn agent_id(&self) -> &str {
        &self.agent_id
    }

    fn session_root(&self) -> PathBuf {
        self.root.clone()
    }

    fn file_pattern(&self) -> &str {
        &self.file_pattern
    }

    fn parse_meta(&self, file_path: &Path) -> Result<ParsedMeta> {
        let entries = Self::read_jsonl_entries(file_path)?;
        let first = entries.first().context("Empty file")?;

        let native_session_id = file_path
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("unknown")
            .to_string();

        let title = first.get("content").and_then(|c| c.as_str()).map(|s| {
            let truncated: String = s.chars().take(80).collect();
            truncated
        });

        let started_at = first.get("timestamp").and_then(|t| t.as_i64()).unwrap_or(0);

        let updated_at = entries
            .last()
            .and_then(|e| e.get("timestamp"))
            .and_then(|t| t.as_i64())
            .unwrap_or(started_at);

        let message_count = u32::try_from(entries.len()).expect("entry count fits u32");

        let project_path = first
            .get("project_path")
            .and_then(|p| p.as_str())
            .map(|s| s.to_string());

        Ok(ParsedMeta {
            native_session_id,
            title,
            first_user_message: None,
            recent_messages: Vec::new(),
            model: None,
            started_at,
            updated_at,
            message_count,
            project_path,
        })
    }

    fn parse_messages(&self, file_path: &Path) -> Result<Vec<ParsedMessage>> {
        self.parse_calls
            .fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        let entries = Self::read_jsonl_entries(file_path)?;
        let mut messages = Vec::new();
        for (seq, entry) in entries.iter().enumerate() {
            let role = entry
                .get("role")
                .and_then(|r| r.as_str())
                .unwrap_or("user")
                .to_string();
            let content = entry
                .get("content")
                .and_then(|c| c.as_str())
                .unwrap_or("")
                .to_string();
            let timestamp = entry.get("timestamp").and_then(|t| t.as_i64()).unwrap_or(0);
            let raw_seq = entry
                .get("seq")
                .and_then(|s| s.as_u64())
                .unwrap_or(seq as u64);
            let seq_value = u32::try_from(raw_seq).expect("seq fits u32");
            let blocks = entry
                .get("blocks")
                .and_then(|b| serde_json::from_value(b.clone()).ok())
                .unwrap_or_default();
            messages.push(ParsedMessage {
                role,
                content,
                blocks,
                model: None,
                timestamp,
                seq: seq_value,
            });
        }
        Ok(messages)
    }

    fn extract_session_id(&self, file_path: &Path) -> Option<String> {
        file_path
            .file_stem()
            .and_then(|s| s.to_str())
            .map(|s| s.to_string())
    }

    fn resume_command(&self, native_session_id: &str, _project_path: &str) -> Option<Vec<String>> {
        Some(vec![
            "test-agent".to_string(),
            "resume".to_string(),
            native_session_id.to_string(),
        ])
    }

    fn delete_support(&self) -> SessionDeleteSupport {
        match self.delete {
            TestDelete::Default => SessionDeleteSupport::Unsupported,
            TestDelete::Storage | TestDelete::StorageWithSiblings(_) => {
                SessionDeleteSupport::Storage
            }
            TestDelete::Native(_) => SessionDeleteSupport::Native,
        }
    }

    fn delete_command(
        &self,
        _native_session_id: &str,
        _project_path: Option<&str>,
        _file_path: &Path,
    ) -> Option<Vec<String>> {
        match &self.delete {
            TestDelete::Native(argv) => Some(argv.clone()),
            _ => None,
        }
    }

    fn delete_targets(&self, file_path: &Path, _native_session_id: &str) -> Vec<PathBuf> {
        match &self.delete {
            TestDelete::StorageWithSiblings(suffixes) => {
                let mut targets = vec![file_path.to_path_buf()];
                let stem = file_path
                    .file_stem()
                    .map(|s| s.to_string_lossy().to_string())
                    .unwrap_or_default();
                for suffix in suffixes {
                    targets.push(file_path.with_file_name(format!("{stem}{suffix}")));
                }
                targets
            }
            _ => vec![file_path.to_path_buf()],
        }
    }
}

fn create_fixture(dir: &TempDir, name: &str, project_path: Option<&str>) -> PathBuf {
    let path = dir.path().join(name);
    let mut content = String::new();

    let pp_json = match project_path {
        Some(pp) => format!(r#","project_path":"{}""#, pp),
        None => String::new(),
    };

    content.push_str(&format!(
            r#"{{"role":"user","content":"Hello, I need help with login","timestamp":1700000000000,"seq":1{pp_json}}}"#,
        ));
    content.push('\n');
    content.push_str(
            r#"{"role":"assistant","content":"Sure, let me look at the login flow. The issue might be in the auth middleware.","timestamp":1700000001000,"seq":2}"#,
        );
    content.push('\n');
    content.push_str(
            r#"{"role":"user","content":"I tried your suggestion but it still fails","timestamp":1700000002000,"seq":3}"#,
        );
    content.push('\n');

    std::fs::write(&path, content).expect("Failed to write fixture file");
    path
}

#[test]
fn should_scan_single_agent() {
    let dir = TempDir::new().unwrap();
    create_fixture(&dir, "session-1.jsonl", Some("/projects/test"));

    let adapter = TestAdapter::new("test-agent", dir.path().to_path_buf());
    let manager = ConversationManager::new(vec![Box::new(adapter)]);

    let reports = manager.scan_all(None).unwrap();
    assert_eq!(reports.len(), 1);
    assert_eq!(reports[0].agent_id, "test-agent");
    assert_eq!(reports[0].sessions_found, 1);
    assert!(reports[0].errors.is_empty());
}

#[test]
fn should_scan_all_agents() {
    let dir1 = TempDir::new().unwrap();
    let dir2 = TempDir::new().unwrap();
    create_fixture(&dir1, "session-1.jsonl", Some("/projects/test"));
    create_fixture(&dir2, "session-2.jsonl", Some("/projects/test"));

    let adapter1 = TestAdapter::new("agent-a", dir1.path().to_path_buf());
    let adapter2 = TestAdapter::new("agent-b", dir2.path().to_path_buf());
    let manager = ConversationManager::new(vec![Box::new(adapter1), Box::new(adapter2)]);

    let reports = manager.scan_all(None).unwrap();
    assert_eq!(reports.len(), 2);
}

#[test]
fn should_list_conversations_filtered_by_project_path() {
    let dir = TempDir::new().unwrap();
    create_fixture(&dir, "session-1.jsonl", Some("/projects/alpha"));
    create_fixture(&dir, "session-2.jsonl", Some("/projects/beta"));

    let adapter = TestAdapter::new("test-agent", dir.path().to_path_buf());
    let manager = ConversationManager::new(vec![Box::new(adapter)]);
    manager.scan_all(None).unwrap();

    let results = manager
        .list(
            ListScope::Project(&ProjectScope::for_test(&["/projects/alpha"])),
            None,
        )
        .unwrap();
    assert_eq!(results.len(), 1);
    assert_eq!(results[0].project_path.as_deref(), Some("/projects/alpha"));
}

#[test]
fn should_list_conversations_filtered_by_agent_id() {
    let dir = TempDir::new().unwrap();
    create_fixture(&dir, "session-1.jsonl", Some("/projects/test"));

    let adapter = TestAdapter::new("test-agent", dir.path().to_path_buf());
    let manager = ConversationManager::new(vec![Box::new(adapter)]);
    manager.scan_all(None).unwrap();

    let results = manager.list(ListScope::All, Some("test-agent")).unwrap();
    assert_eq!(results.len(), 1);

    let results = manager.list(ListScope::All, Some("nonexistent")).unwrap();
    assert!(results.is_empty());
}

#[test]
fn should_list_return_empty_when_cache_empty() {
    let manager = ConversationManager::new(Vec::new());
    let results = manager.list(ListScope::All, None).unwrap();
    assert!(results.is_empty());
}

#[test]
fn should_get_messages_for_conversation() {
    let dir = TempDir::new().unwrap();
    create_fixture(&dir, "session-1.jsonl", Some("/projects/test"));

    let adapter = TestAdapter::new("test-agent", dir.path().to_path_buf());
    let manager = ConversationManager::new(vec![Box::new(adapter)]);
    manager.scan_all(None).unwrap();

    let list = manager.list(ListScope::All, None).unwrap();
    let conv_id = &list[0].id;

    let messages = manager.get_messages(conv_id).unwrap();
    assert_eq!(messages.len(), 3);
    assert_eq!(messages[0].role, "user");
    assert_eq!(messages[1].role, "assistant");
    assert_eq!(messages[2].role, "user");
    assert_eq!(messages[0].seq, 1);
}

#[test]
fn should_get_messages_fails_for_unknown_conversation() {
    let manager = ConversationManager::new(Vec::new());
    let result = manager.get_messages("unknown:session");
    assert!(result.is_err());
}

#[test]
fn should_search_by_title() {
    let dir = TempDir::new().unwrap();
    create_fixture(&dir, "session-1.jsonl", Some("/projects/test"));

    let adapter = TestAdapter::new("test-agent", dir.path().to_path_buf());
    let manager = ConversationManager::new(vec![Box::new(adapter)]);
    manager.scan_all(None).unwrap();

    let results = manager.search("login", None).unwrap();
    assert_eq!(results.len(), 1);

    let results = manager.search("nonexistent", None).unwrap();
    assert!(results.is_empty());
}

#[test]
fn should_search_return_empty_for_empty_query() {
    let dir = TempDir::new().unwrap();
    create_fixture(&dir, "session-1.jsonl", Some("/projects/test"));

    let adapter = TestAdapter::new("test-agent", dir.path().to_path_buf());
    let manager = ConversationManager::new(vec![Box::new(adapter)]);
    manager.scan_all(None).unwrap();

    let results = manager.search("", None).unwrap();
    assert!(results.is_empty());
}

#[test]
fn should_update_meta() {
    let dir = TempDir::new().unwrap();
    create_fixture(&dir, "session-1.jsonl", Some("/projects/test"));

    let adapter = TestAdapter::new("test-agent", dir.path().to_path_buf());
    let manager = ConversationManager::new(vec![Box::new(adapter)]);
    manager.scan_all(None).unwrap();

    let list = manager.list(ListScope::All, None).unwrap();
    let conv_id = &list[0].id;

    manager
        .update_meta(
            conv_id,
            Some("Custom Title".to_string()),
            Some(vec!["bug".to_string()]),
        )
        .unwrap();

    let updated = manager.list(ListScope::All, None).unwrap();
    assert_eq!(updated[0].user_title.as_deref(), Some("Custom Title"));
    assert_eq!(updated[0].tags, vec!["bug"]);
}

#[test]
fn should_get_resume_command() {
    let dir = TempDir::new().unwrap();
    create_fixture(&dir, "session-1.jsonl", Some("/projects/test"));

    let adapter = TestAdapter::new("test-agent", dir.path().to_path_buf());
    let manager = ConversationManager::new(vec![Box::new(adapter)]);
    manager.scan_all(None).unwrap();

    let list = manager.list(ListScope::All, None).unwrap();
    let conv_id = &list[0].id;

    let cmd = manager.get_resume_command(conv_id).unwrap();
    assert!(cmd.is_some());
    assert_eq!(cmd.unwrap(), vec!["test-agent", "resume", "session-1"]);
}

#[test]
fn should_build_resume_context() {
    let dir = TempDir::new().unwrap();
    create_fixture(&dir, "session-1.jsonl", Some("/projects/test"));

    let adapter = TestAdapter::new("test-agent", dir.path().to_path_buf());
    let manager = ConversationManager::new(vec![Box::new(adapter)]);
    manager.scan_all(None).unwrap();

    let list = manager.list(ListScope::All, None).unwrap();
    let conv_id = &list[0].id;

    let context = manager.build_resume_context(conv_id, 2).unwrap();
    assert!(context.contains("[USER]"));
    assert!(context.contains("[ASSISTANT]"));
    assert!(context.contains("Continue:"));
}

#[test]
fn should_export_markdown() {
    let dir = TempDir::new().unwrap();
    create_fixture(&dir, "session-1.jsonl", Some("/projects/test"));

    let adapter = TestAdapter::new("test-agent", dir.path().to_path_buf());
    let manager = ConversationManager::new(vec![Box::new(adapter)]);
    manager.scan_all(None).unwrap();

    let list = manager.list(ListScope::All, None).unwrap();
    let conv_id = &list[0].id;

    let md = manager.export_markdown(conv_id).unwrap();
    assert!(md.starts_with("# "));
    assert!(md.contains("**Agent**: test-agent"));
    assert!(md.contains("### user"));
    assert!(md.contains("### assistant"));
}

/// 根不存在必须**说出来**，而不是安静返回 0 条。
///
/// 变异验证：把 `scan_report` 的 `root_exists` / 错误记录去掉，本用例必红 ——
/// 那正是 qoder 半年无人发现的形态（`~/.qodercli/projects` 从未存在过）。
#[test]
fn should_report_a_missing_scan_root_instead_of_failing_silently() {
    let dir = TempDir::new().unwrap();
    // Use a subdirectory that doesn't exist
    let nonexistent = dir.path().join("nonexistent");

    let adapter = TestAdapter::new("test-agent", nonexistent.clone());
    let manager = ConversationManager::new(vec![Box::new(adapter)]);

    let reports = manager.scan_all(None).unwrap();
    let report = &reports[0];
    assert_eq!(report.sessions_found, 0);
    assert!(!report.root_exists, "根不存在必须体现在报告里");
    assert_eq!(report.transcript_root, nonexistent.display().to_string());
    assert!(
        report.errors.iter().any(|e| e.contains("does not exist")),
        "缺失的根必须进 errors（这是唯一能被设置页 / 日志看见的信号）: {:?}",
        report.errors
    );
}

// ─── L0: file_pattern nested scan contract ───

#[test]
fn should_normalize_basename_pattern_with_globstar_prefix() {
    assert_eq!(normalize_file_pattern("*.jsonl"), "**/*.jsonl");
    assert_eq!(
        normalize_file_pattern("rollout-*.jsonl"),
        "**/rollout-*.jsonl"
    );
    assert_eq!(normalize_file_pattern("**/*.jsonl"), "**/*.jsonl");
    assert_eq!(normalize_file_pattern("a/b/*.json"), "a/b/*.json");
    assert_eq!(normalize_file_pattern("  *.json  "), "**/*.json");
}

#[test]
fn should_match_nested_and_top_level_with_globstar_pattern() {
    let re = pattern_to_regex(&normalize_file_pattern("rollout-*.jsonl"));
    assert!(re.is_match("rollout-2026-07-16T11-08-58-uuid.jsonl"));
    assert!(re.is_match("2026/07/16/rollout-2026-07-16T11-08-58-uuid.jsonl"));
    assert!(!re.is_match("2026/07/16/other.jsonl"));

    let re_jsonl = pattern_to_regex(&normalize_file_pattern("*.jsonl"));
    assert!(re_jsonl.is_match("session-1.jsonl"));
    assert!(re_jsonl.is_match("sanitized-path/session-1.jsonl"));
}

#[test]
fn should_scan_nested_rollout_layout_with_basename_pattern() {
    let dir = TempDir::new().unwrap();
    let nested = dir.path().join("2026").join("07").join("16");
    std::fs::create_dir_all(&nested).unwrap();
    let name = "rollout-2026-07-16T11-08-58-019f68e6-1a7f-75e0-8765-84171499aa7b.jsonl";
    create_fixture(
        &dir,
        &format!("2026/07/16/{name}"),
        Some("/projects/nested"),
    );

    let mut adapter = TestAdapter::new("codex-like", dir.path().to_path_buf());
    adapter.file_pattern = "rollout-*.jsonl".to_string();
    let manager = ConversationManager::new(vec![Box::new(adapter)]);

    let reports = manager.scan_all(None).unwrap();
    assert_eq!(reports.len(), 1);
    assert_eq!(
        reports[0].sessions_found, 1,
        "basename pattern must discover nested rollout-*.jsonl"
    );
    assert!(
        reports[0].errors.is_empty(),
        "unexpected scan errors: {:?}",
        reports[0].errors
    );

    let list = manager.list(ListScope::All, None).unwrap();
    assert_eq!(list.len(), 1);
    assert!(list[0].native_session_id.contains("rollout-"));
}

#[test]
fn should_scan_nested_sanitized_path_with_star_jsonl_pattern() {
    let dir = TempDir::new().unwrap();
    let nested = dir.path().join("-Users-tomgs-project");
    std::fs::create_dir_all(&nested).unwrap();
    create_fixture(
        &dir,
        "-Users-tomgs-project/session-abc.jsonl",
        Some("/Users/tomgs/project"),
    );

    // Default TestAdapter pattern is `*.jsonl` (basename-only)
    let adapter = TestAdapter::new("pi-like", dir.path().to_path_buf());
    let manager = ConversationManager::new(vec![Box::new(adapter)]);

    let reports = manager.scan_all(None).unwrap();
    assert_eq!(
        reports[0].sessions_found, 1,
        "*.jsonl must discover nested sanitized-path sessions"
    );
    let list = manager
        .list(
            ListScope::Project(&ProjectScope::for_test(&["/Users/tomgs/project"])),
            None,
        )
        .unwrap();
    assert_eq!(list.len(), 1);
}

#[test]
fn should_report_zero_sessions_when_root_has_files_but_no_pattern_hits() {
    let dir = TempDir::new().unwrap();
    // File exists under root but does not match rollout-*.jsonl
    std::fs::write(dir.path().join("notes.txt"), "noise").unwrap();

    let mut adapter = TestAdapter::new("codex-like", dir.path().to_path_buf());
    adapter.file_pattern = "rollout-*.jsonl".to_string();
    let manager = ConversationManager::new(vec![Box::new(adapter)]);

    let reports = manager.scan_all(None).unwrap();
    assert_eq!(reports[0].sessions_found, 0);
    assert!(
        reports[0]
            .errors
            .iter()
            .any(|e| e.contains("scan found 0 sessions") && e.contains("files_seen=")),
        "expected observability error, got {:?}",
        reports[0].errors
    );
}

#[test]
fn should_get_resume_command_even_without_project_path_when_adapter_allows() {
    // TestAdapter ignores project_path and always returns Some; scan and get_resume
    // must stay consistent (no fake "/" probe vs runtime None split).
    let dir = TempDir::new().unwrap();
    create_fixture(&dir, "session-1.jsonl", None);

    let adapter = TestAdapter::new("test-agent", dir.path().to_path_buf());
    let manager = ConversationManager::new(vec![Box::new(adapter)]);
    manager.scan_all(None).unwrap();

    let list = manager.list(ListScope::All, None).unwrap();
    let conv = &list[0];
    assert!(
        conv.supports_resume,
        "supports_resume must match resume_command capability even when project_path is None"
    );

    let cmd = manager.get_resume_command(&conv.id).unwrap();
    assert_eq!(
        cmd,
        Some(vec![
            "test-agent".to_string(),
            "resume".to_string(),
            conv.native_session_id.clone(),
        ])
    );
}

/// 实时会话只有 agent + 原生 id，没有 conversation 缓存条目 —— 恢复命令仍要能取到，
/// 否则「点了没反应」会变成「必须先去 Histor 打开一次才能恢复」。
#[test]
fn resume_command_for_native_does_not_need_a_scanned_conversation() {
    let dir = TempDir::new().unwrap();
    let adapter = TestAdapter::new("test-agent", dir.path().to_path_buf());
    let manager = ConversationManager::new(vec![Box::new(adapter)]);

    // 没有 scan_all：缓存是空的。
    assert_eq!(
        manager.resume_command_for_native("test-agent", "native-42", "/proj"),
        Some(vec![
            "test-agent".to_string(),
            "resume".to_string(),
            "native-42".to_string(),
        ])
    );
    // 未注册的 agent ⇒ None（不猜命令）。
    assert_eq!(
        manager.resume_command_for_native("ghost", "native-42", "/proj"),
        None
    );
}

#[test]
fn should_set_supports_resume_false_when_adapter_returns_none() {
    struct NoResumeAdapter {
        inner: TestAdapter,
    }
    impl AgentSessionAdapter for NoResumeAdapter {
        fn agent_id(&self) -> &str {
            self.inner.agent_id()
        }
        fn session_root(&self) -> PathBuf {
            self.inner.session_root()
        }
        fn file_pattern(&self) -> &str {
            self.inner.file_pattern()
        }
        fn parse_meta(&self, p: &Path) -> Result<ParsedMeta> {
            self.inner.parse_meta(p)
        }
        fn parse_messages(&self, p: &Path) -> Result<Vec<ParsedMessage>> {
            self.inner.parse_messages(p)
        }
        fn extract_session_id(&self, p: &Path) -> Option<String> {
            self.inner.extract_session_id(p)
        }
        fn resume_command(
            &self,
            _native_session_id: &str,
            _project_path: &str,
        ) -> Option<Vec<String>> {
            None
        }
    }

    let dir = TempDir::new().unwrap();
    create_fixture(&dir, "session-1.jsonl", Some("/projects/p"));
    let manager = ConversationManager::new(vec![Box::new(NoResumeAdapter {
        inner: TestAdapter::new("test-agent", dir.path().to_path_buf()),
    })]);
    manager.scan_all(None).unwrap();
    let list = manager.list(ListScope::All, None).unwrap();
    assert!(!list[0].supports_resume);
    assert!(manager.get_resume_command(&list[0].id).unwrap().is_none());
}

#[test]
fn should_return_error_for_invalid_conversation_id() {
    let manager = ConversationManager::new(Vec::new());
    let result = manager.get_messages("no-colon");
    assert!(result.is_err());
}

#[test]
fn should_parse_conversation_id_format() {
    let (agent, native) = parse_conversation_id("agent:session-1").unwrap();
    assert_eq!(agent, "agent");
    assert_eq!(native, "session-1");
}

#[test]
fn should_parse_conversation_id_with_multiple_colons() {
    let (agent, native) = parse_conversation_id("codex:2025/01/01/session-uuid").unwrap();
    assert_eq!(agent, "codex");
    assert_eq!(native, "2025/01/01/session-uuid");
}

#[test]
fn should_return_none_for_empty_id() {
    assert!(parse_conversation_id("").is_none());
}

// ─── 集成测试：模拟真实 Claude Code 目录结构 ───

/// 在指定目录下创建模拟的 Claude Code 会话文件（真实格式）
fn create_claude_session_file(dir: &std::path::Path, subdir: &str, filename: &str) {
    let session_dir = dir.join(subdir);
    std::fs::create_dir_all(&session_dir).unwrap();
    let file_path = session_dir.join(filename);
    let mut content = String::new();
    // mode line
    content.push_str(r#"{"type":"mode","mode":"normal","sessionId":"fake-session-1"}"#);
    content.push('\n');
    // user message (new format: message is a string)
    content.push_str(
            r#"{"type":"user","uuid":"u1","parentUuid":"root","timestamp":"2025-01-15T10:00:01Z","message":"Can you help with the login bug?","cwd":"/Users/tomgs/my-project"}"#,
        );
    content.push('\n');
    // assistant message
    content.push_str(
            r#"{"type":"assistant","uuid":"a1","parentUuid":"u1","timestamp":"2025-01-15T10:00:30Z","message":{"content":[{"type":"text","text":"Sure, checking the login flow."}]}}"#,
        );
    content.push('\n');
    std::fs::write(&file_path, content).unwrap();
}

#[test]
fn should_scan_real_claude_code_structure() {
    use crate::conversation::adapters::ClaudeCodeAdapter;

    let dir = TempDir::new().unwrap();
    let root = dir.path();

    // 模拟 ~/.claude/projects/-Users-tomgs-my-project/session.jsonl
    create_claude_session_file(root, "-Users-tomgs-my-project", "fake-session-1.jsonl");

    // 创建一个指向该 root 的适配器（覆盖默认 ~/.claude/projects 路径）
    struct TestClaudeAdapter {
        root: PathBuf,
    }
    impl AgentSessionAdapter for TestClaudeAdapter {
        fn agent_id(&self) -> &str {
            "claude-code"
        }
        fn session_root(&self) -> PathBuf {
            self.root.clone()
        }
        fn file_pattern(&self) -> &str {
            "**/*.jsonl"
        }
        fn parse_meta(&self, file_path: &Path) -> Result<ParsedMeta> {
            ClaudeCodeAdapter.parse_meta(file_path)
        }
        fn parse_messages(&self, file_path: &Path) -> Result<Vec<ParsedMessage>> {
            ClaudeCodeAdapter.parse_messages(file_path)
        }
        fn extract_session_id(&self, file_path: &Path) -> Option<String> {
            ClaudeCodeAdapter.extract_session_id(file_path)
        }
        fn resume_command(&self, sid: &str, pp: &str) -> Option<Vec<String>> {
            ClaudeCodeAdapter.resume_command(sid, pp)
        }
    }

    let adapter = TestClaudeAdapter {
        root: root.to_path_buf(),
    };
    let manager = ConversationManager::new(vec![Box::new(adapter)]);

    // 扫描
    let reports = manager.scan_all(None).unwrap();
    assert_eq!(reports.len(), 1);
    assert_eq!(reports[0].sessions_found, 1);
    assert!(reports[0].errors.is_empty());

    // 列表：按 project_path 过滤
    let results = manager
        .list(
            ListScope::Project(&ProjectScope::for_test(&["/Users/tomgs/my-project"])),
            None,
        )
        .unwrap();
    assert_eq!(results.len(), 1);
    assert_eq!(results[0].agent_id, "claude-code");
    assert_eq!(results[0].message_count, 2);
    assert!(results[0].preview.contains("login bug"));
    assert_eq!(
        results[0].project_path.as_deref(),
        Some("/Users/tomgs/my-project")
    );

    // 列表：无过滤
    let all = manager.list(ListScope::All, None).unwrap();
    assert_eq!(all.len(), 1);
}

// ─── Resume 命令构造测试（验证每个 Agent 的正确 resume 命令）───

#[test]
fn claude_code_resume_command() {
    use crate::conversation::adapters::ClaudeCodeAdapter;
    let cmd = ClaudeCodeAdapter
        .resume_command("40fb5179-2c80-45a9-8ac0-56ce8ab4178e", "/test")
        .expect("Claude Code should support resume");
    assert_eq!(
        cmd,
        vec!["--resume", "40fb5179-2c80-45a9-8ac0-56ce8ab4178e"]
    );
}

#[test]
fn codex_resume_command() {
    use crate::conversation::adapters::CodexAdapter;
    let cmd = CodexAdapter
        .resume_command("session-uuid-123", "/test")
        .expect("Codex should support resume");
    assert_eq!(cmd, vec!["resume", "session-uuid-123"]);
}

#[test]
fn codebuddy_resume_command() {
    use crate::conversation::adapters::CodeBuddyAdapter;
    let cmd = CodeBuddyAdapter
        .resume_command("session-abc", "/test")
        .expect("CodeBuddy should support resume");
    assert_eq!(cmd, vec!["--resume", "session-abc"]);
}

#[test]
fn pi_resume_command() {
    use crate::conversation::adapters::PiAdapter;
    let cmd = PiAdapter
        .resume_command("pi-session-1", "/test")
        .expect("Pi should support resume via --session");
    assert_eq!(cmd, vec!["--session", "pi-session-1"]);
}

#[test]
fn gemini_resume_command_returns_none() {
    use crate::conversation::adapters::GeminiAdapter;
    let cmd = GeminiAdapter.resume_command("test", "/test");
    assert!(cmd.is_none(), "Gemini should not support native CLI resume");
}

#[test]
fn qoder_resume_command_returns_none() {
    use crate::conversation::adapters::QoderAdapter;
    let cmd = QoderAdapter.resume_command("test", "/test");
    assert!(cmd.is_none(), "Qoder should not support native CLI resume");
}

#[test]
fn opencode_resume_command() {
    use crate::conversation::adapters::OpenCodeAdapter;
    let cmd = OpenCodeAdapter
        .resume_command("ses-abc", "/test")
        .expect("OpenCode should support resume via --session");
    assert_eq!(cmd, vec!["--session", "ses-abc"]);
}

/// 验证通过 Manager.get_resume_command 的完整路径（使用封装适配器避免扫描真实目录）
#[test]
fn manager_get_resume_command_claude_code() {
    use crate::conversation::adapters::ClaudeCodeAdapter;

    let dir = TempDir::new().unwrap();
    create_claude_session_file(dir.path(), "-Users-tomgs-test", "session.jsonl");

    // 封装适配器：复用 ClaudeCodeAdapter 的解析逻辑，但指向测试目录
    struct TestAdapter {
        root: PathBuf,
    }
    impl AgentSessionAdapter for TestAdapter {
        fn agent_id(&self) -> &str {
            "claude-code"
        }
        fn session_root(&self) -> PathBuf {
            self.root.clone()
        }
        fn file_pattern(&self) -> &str {
            "**/*.jsonl"
        }
        fn parse_meta(&self, p: &Path) -> Result<ParsedMeta> {
            ClaudeCodeAdapter.parse_meta(p)
        }
        fn parse_messages(&self, p: &Path) -> Result<Vec<ParsedMessage>> {
            ClaudeCodeAdapter.parse_messages(p)
        }
        fn extract_session_id(&self, p: &Path) -> Option<String> {
            ClaudeCodeAdapter.extract_session_id(p)
        }
        fn resume_command(&self, sid: &str, pp: &str) -> Option<Vec<String>> {
            ClaudeCodeAdapter.resume_command(sid, pp)
        }
    }

    let manager = ConversationManager::new(vec![Box::new(TestAdapter {
        root: dir.path().to_path_buf(),
    })]);
    manager.scan_all(None).unwrap();

    let list = manager.list(ListScope::All, None).unwrap();
    assert!(!list.is_empty(), "should find at least one conversation");
    let conv_id = &list[0].id;

    let cmd = manager
        .get_resume_command(conv_id)
        .expect("should get resume command")
        .expect("should have resume args");
    assert_eq!(cmd.len(), 2, "resume command should have 2 args");
    assert_eq!(cmd[0], "--resume", "first arg should be --resume");
}

fn meta_with(
    native_session_id: &str,
    title: Option<&str>,
    first_user_message: Option<&str>,
) -> ParsedMeta {
    ParsedMeta {
        native_session_id: native_session_id.to_string(),
        title: title.map(|s| s.to_string()),
        first_user_message: first_user_message.map(|s| s.to_string()),
        model: None,
        started_at: 0,
        updated_at: 0,
        message_count: 0,
        recent_messages: Vec::new(),
        project_path: None,
    }
}

#[test]
fn resolve_title_prefers_ai_title_over_user_message() {
    let meta = meta_with(
        "sess9876abcd",
        Some("AI Summary Title"),
        Some("raw user request"),
    );
    assert_eq!(
        resolve_title(&meta.title_candidates(), "claude-code", "sess9876abcd"),
        "AI Summary Title"
    );
}

#[test]
fn resolve_title_falls_back_to_user_message() {
    let meta = meta_with(
        "sess9876abcd",
        None,
        Some("  help me fix the <system-reminder>secret</system-reminder> bug  "),
    );
    assert_eq!(
        resolve_title(&meta.title_candidates(), "claude-code", "sess9876abcd"),
        // 单一判据的 `Prompt` 策略会剥掉客套包装（`help me …` → `…`），与实时侧栏一致；
        // 旧实现（`normalize_session_text`）不剥，这正是两条路径分叉的例子之一。
        "fix the bug"
    );
}

#[test]
fn resolve_title_falls_back_to_agent_and_session_id() {
    let meta = meta_with("sess9876abcd", None, None);
    assert_eq!(
        resolve_title(&meta.title_candidates(), "opencode", "sess9876abcd"),
        "opencode sess9876"
    );
}

#[test]
fn should_reuse_file_meta_cache_on_second_scan_and_preserve_user_edits() {
    let _guard = crate::conversation::scan_cache::reset_scan_parse_cache_for_tests();
    let dir = TempDir::new().unwrap();
    create_fixture(&dir, "sess-cache.jsonl", Some("/proj/a"));
    let adapter = TestAdapter::new("test-agent", dir.path().to_path_buf());
    let manager = ConversationManager::new(vec![Box::new(adapter)]);

    let first = manager.scan_all(None).unwrap();
    assert_eq!(first[0].sessions_found, 1);
    let id = manager.list(ListScope::All, None).unwrap()[0].id.clone();
    manager
        .update_meta(&id, Some("My Title".into()), Some(vec!["tag1".into()]))
        .unwrap();

    // Second scan: fingerprint hit path should still restore user_title/tags.
    let second = manager.scan_all(None).unwrap();
    assert_eq!(second[0].sessions_found, 1);
    let listed = manager.list(ListScope::All, None).unwrap();
    assert_eq!(listed.len(), 1);
    assert_eq!(listed[0].user_title.as_deref(), Some("My Title"));
    assert_eq!(listed[0].tags, vec!["tag1".to_string()]);
}

/// 一个**带项目级发现**的夹具：目录编码走 Claude 字母表（与真实 claude-code 适配器
/// 同一函数），会话的 `project_path` 从转录内容读（同真实适配器的 `cwd` 口径）。
///
/// 存在的理由：`TestAdapter` 不覆写 `discovery_roots`，用它写「扫描范围」的用例只能证明
/// 「没有范围」，而缺陷恰恰在**有范围**那一支。
struct ScopedJsonlAdapter {
    root: PathBuf,
}

impl AgentSessionAdapter for ScopedJsonlAdapter {
    fn agent_id(&self) -> &str {
        "scoped-jsonl"
    }
    fn session_root(&self) -> PathBuf {
        self.root.clone()
    }
    fn file_pattern(&self) -> &str {
        "*.jsonl"
    }
    fn discovery_roots(&self, project_roots: Option<&[PathBuf]>) -> Option<Vec<PathBuf>> {
        crate::conversation::scope::discovery_roots_for(
            self.root.clone(),
            project_roots,
            crate::conversation::scope::EncodeStyle::Claude,
        )
    }
    fn parse_meta(&self, file_path: &Path) -> Result<ParsedMeta> {
        let entries = TestAdapter::read_jsonl_entries(file_path)?;
        let first = entries.first().context("Empty file")?;
        Ok(ParsedMeta {
            native_session_id: file_path
                .file_stem()
                .and_then(|s| s.to_str())
                .unwrap_or("x")
                .to_string(),
            title: Some("hello".into()),
            first_user_message: None,
            recent_messages: vec![],
            model: None,
            started_at: 1,
            updated_at: 2,
            message_count: 1,
            project_path: first
                .get("project_path")
                .and_then(|p| p.as_str())
                .map(str::to_string),
        })
    }
    fn parse_messages(&self, _file_path: &Path) -> Result<Vec<ParsedMessage>> {
        Ok(vec![])
    }
    fn extract_session_id(&self, file_path: &Path) -> Option<String> {
        file_path
            .file_stem()
            .and_then(|s| s.to_str())
            .map(str::to_string)
    }
    fn resume_command(&self, _id: &str, _pp: &str) -> Option<Vec<String>> {
        None
    }
}

/// 写一条「某 cwd 下的会话」：目录名按 CLI 的编码规则，正文里记着那个 cwd。
///
/// 路径全部由 `tempdir()` 推导（红线 13）。
fn write_scoped_fixture(transcript_root: &Path, cwd: &Path, name: &str) {
    let encoded = crate::conversation::scope::encode_claude_project_path(&cwd.to_string_lossy());
    let dir = transcript_root.join(encoded);
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(
        dir.join(format!("{name}.jsonl")),
        format!(
            "{{\"role\":\"user\",\"content\":\"hello\",\"timestamp\":1,\"project_path\":{}}}\n",
            serde_json::to_string(&cwd.to_string_lossy()).unwrap()
        ),
    )
    .unwrap();
}

/// 项目范围是**根集合**：团队在外部工作树（`~/.neeko/worktrees/<name>` 的形态）里跑出来的
/// 转录，只要把该工作树的根也算进来就能被发现、被归属。
///
/// 反证面：只给项目根时那条转录**根本不会被发现**（路径编码的目录不在项目根编码的前缀扩展
/// 里）—— 这正是本任务修复的缺陷，所以第一段断言必须成立。
#[test]
fn a_worktree_scan_finds_sessions_encoded_under_the_worktree() {
    let dir = TempDir::new().unwrap();
    // 工作树刻意放在项目目录**之外**（Neeko 的默认布局）。
    let project = dir.path().join("project");
    let worktree = dir.path().join("neeko-worktrees").join("wt");
    let transcripts = dir.path().join("transcripts");
    std::fs::create_dir_all(&project).unwrap();
    std::fs::create_dir_all(&worktree).unwrap();
    write_scoped_fixture(&transcripts, &project, "main");
    write_scoped_fixture(&transcripts, &worktree, "wt");

    let manager =
        ConversationManager::new(vec![Box::new(ScopedJsonlAdapter { root: transcripts })]);

    // ① 只给项目根：工作树的会话扫不到（缺陷形态）。
    let project_only = [project.clone()];
    manager.scan_all(Some(&project_only)).unwrap();
    assert_eq!(
        manager.list(ListScope::All, None).unwrap().len(),
        1,
        "前提：只用项目根编码时，工作树的转录不在发现范围内"
    );

    // ② 根集合（项目根 + 工作树）：两条都进缓存。
    let roots = [project.clone(), worktree.clone()];
    manager.scan_all(Some(&roots)).unwrap();
    assert_eq!(
        manager.list(ListScope::All, None).unwrap().len(),
        2,
        "每个根都要编码（只拿第一个 = 工作树那半漏掉）"
    );

    // ③ 归属：工作树的会话属于**同一个项目**（History 面板要的就是这个）。
    let project_s = project.to_string_lossy().to_string();
    let worktree_s = worktree.to_string_lossy().to_string();
    let scope = ProjectScope::for_test(&[&project_s, &worktree_s]);
    let page = manager
        .list_page(ListScope::Project(&scope), None, 0, 0)
        .unwrap();
    assert_eq!(page.total, 2, "工作树里的会话属于同一个项目");

    // ④ 搜索用同一份范围（否则「列表看得到、搜索搜不到」）。
    assert_eq!(manager.search("hello", Some(&scope)).unwrap().len(), 2);
}

/// 扫描范围收窄到本项目时，**别的项目**的会话不会被算成本项目的。
///
/// 注意判据的位置：CLI 的目录编码天生歧义（`-a-proj-other` 以 `-a-proj-` 开头，
/// `dir_matches_project_scope` 会把它一起走进来 —— 那是既有行为，见 `scope.rs`）。
/// **归属**不由编码决定，而由 `ProjectScope::owns` 的分量边界决定 —— 这条用例钉住的
/// 是用户可见的那一半。
#[test]
fn a_scan_scoped_to_the_project_does_not_pick_up_a_sibling_project() {
    let dir = TempDir::new().unwrap();
    let project = dir.path().join("proj");
    let sibling = dir.path().join("proj-other");
    let transcripts = dir.path().join("transcripts");
    std::fs::create_dir_all(&project).unwrap();
    std::fs::create_dir_all(&sibling).unwrap();
    write_scoped_fixture(&transcripts, &project, "mine");
    write_scoped_fixture(&transcripts, &sibling, "theirs");

    let manager =
        ConversationManager::new(vec![Box::new(ScopedJsonlAdapter { root: transcripts })]);
    let roots = [project.clone()];
    manager.scan_all(Some(&roots)).unwrap();

    let project_s = project.to_string_lossy().to_string();
    let scope = ProjectScope::for_test(&[&project_s]);
    let page = manager
        .list_page(ListScope::Project(&scope), None, 0, 0)
        .unwrap();
    assert_eq!(page.total, 1, "同名前缀的另一个项目不属于本项目：{page:?}");
    assert_eq!(page.items[0].native_session_id, "mine");
    assert_eq!(
        manager.search("hello", Some(&scope)).unwrap().len(),
        1,
        "搜索与列表同一份归属判据"
    );
}

#[test]
fn should_scope_walk_to_discovery_roots_only() {
    use crate::conversation::adapter::{ParsedMessage, ParsedMeta};
    use std::path::{Path, PathBuf};
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::Arc;

    struct ScopedAdapter {
        root: PathBuf,
        parse_calls: Arc<AtomicUsize>,
    }

    impl AgentSessionAdapter for ScopedAdapter {
        fn agent_id(&self) -> &str {
            "scoped-test"
        }
        fn session_root(&self) -> PathBuf {
            self.root.clone()
        }
        fn file_pattern(&self) -> &str {
            "*.jsonl"
        }
        fn discovery_roots(&self, project_roots: Option<&[PathBuf]>) -> Option<Vec<PathBuf>> {
            crate::conversation::scope::discovery_roots_for(
                self.root.clone(),
                project_roots,
                crate::conversation::scope::EncodeStyle::Claude,
            )
        }
        fn parse_meta(&self, file_path: &Path) -> Result<ParsedMeta> {
            self.parse_calls.fetch_add(1, Ordering::SeqCst);
            let project = file_path
                .parent()
                .and_then(|p| p.file_name())
                .and_then(|s| s.to_str())
                .map(|s| s.to_string());
            Ok(ParsedMeta {
                native_session_id: file_path
                    .file_stem()
                    .and_then(|s| s.to_str())
                    .unwrap_or("x")
                    .to_string(),
                title: Some("t".into()),
                first_user_message: None,
                recent_messages: vec![],
                model: None,
                started_at: 1,
                updated_at: 2,
                message_count: 1,
                project_path: project,
            })
        }
        fn parse_messages(&self, _file_path: &Path) -> Result<Vec<ParsedMessage>> {
            Ok(vec![])
        }
        fn extract_session_id(&self, file_path: &Path) -> Option<String> {
            file_path
                .file_stem()
                .and_then(|s| s.to_str())
                .map(|s| s.to_string())
        }
        fn resume_command(&self, _id: &str, _pp: &str) -> Option<Vec<String>> {
            None
        }
    }

    let dir = tempfile::TempDir::new().unwrap();
    let root = dir.path();
    let in_scope = root.join("-Users-tomgs-proj");
    let out_scope = root.join("-Users-tomgs-other");
    std::fs::create_dir_all(&in_scope).unwrap();
    std::fs::create_dir_all(&out_scope).unwrap();
    std::fs::write(
        in_scope.join("a.jsonl"),
        "{}
",
    )
    .unwrap();
    std::fs::write(
        out_scope.join("b.jsonl"),
        "{}
",
    )
    .unwrap();

    let parse_calls = Arc::new(AtomicUsize::new(0));
    let manager = ConversationManager::new(vec![Box::new(ScopedAdapter {
        root: root.to_path_buf(),
        parse_calls: parse_calls.clone(),
    })]);

    let roots = [PathBuf::from("/Users/tomgs/proj")];
    let reports = manager.scan_all(Some(&roots)).expect("scoped scan");
    assert_eq!(reports[0].sessions_found, 1);
    assert_eq!(
        parse_calls.load(Ordering::SeqCst),
        1,
        "must not parse out-of-scope project dir"
    );

    let project = ProjectScope::for_test(&["/Users/tomgs/proj"]);
    let page = manager
        .list_page(ListScope::Project(&project), None, 0, 10)
        .unwrap();
    // 夹具把会话的 `project_path` 设成**目录名**（编码后的形态），所以项目归属不成立 ——
    // 这条断言用的是未过滤列表（缓存里有 1 条）。
    assert_eq!(page.total, 0);
    let all = manager.list(ListScope::All, None).unwrap();
    assert_eq!(all.len(), 1);
    assert_eq!(all[0].native_session_id, "a");
    let _ = page;
}

#[test]
fn should_skip_disabled_agents_via_scan_agents_filter() {
    use crate::conversation::adapter::{ParsedMessage, ParsedMeta};
    use std::path::{Path, PathBuf};
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::Arc;

    struct CountingAdapter {
        id: String,
        root: PathBuf,
        calls: Arc<AtomicUsize>,
    }

    impl AgentSessionAdapter for CountingAdapter {
        fn agent_id(&self) -> &str {
            &self.id
        }
        fn session_root(&self) -> PathBuf {
            self.root.clone()
        }
        fn file_pattern(&self) -> &str {
            "*.jsonl"
        }
        fn parse_meta(&self, file_path: &Path) -> Result<ParsedMeta> {
            self.calls.fetch_add(1, Ordering::SeqCst);
            Ok(ParsedMeta {
                native_session_id: file_path
                    .file_stem()
                    .and_then(|s| s.to_str())
                    .unwrap_or("x")
                    .to_string(),
                title: Some("t".into()),
                first_user_message: None,
                recent_messages: vec![],
                model: None,
                started_at: 1,
                updated_at: 2,
                message_count: 1,
                project_path: Some("/p".into()),
            })
        }
        fn parse_messages(&self, _: &Path) -> Result<Vec<ParsedMessage>> {
            Ok(vec![])
        }
        fn extract_session_id(&self, _: &Path) -> Option<String> {
            None
        }
        fn resume_command(&self, _: &str, _: &str) -> Option<Vec<String>> {
            None
        }
    }

    let dir = tempfile::TempDir::new().unwrap();
    std::fs::write(
        dir.path().join("s.jsonl"),
        "{}
",
    )
    .unwrap();
    let calls_a = Arc::new(AtomicUsize::new(0));
    let calls_b = Arc::new(AtomicUsize::new(0));
    let manager = ConversationManager::new(vec![
        Box::new(CountingAdapter {
            id: "agent-a".into(),
            root: dir.path().to_path_buf(),
            calls: calls_a.clone(),
        }),
        Box::new(CountingAdapter {
            id: "agent-b".into(),
            root: dir.path().to_path_buf(),
            calls: calls_b.clone(),
        }),
    ]);

    let only = vec!["agent-a".to_string()];
    let reports = manager.scan_agents(None, Some(&only)).unwrap();
    assert_eq!(reports.len(), 1);
    assert_eq!(reports[0].agent_id, "agent-a");
    assert_eq!(calls_a.load(Ordering::SeqCst), 1);
    assert_eq!(calls_b.load(Ordering::SeqCst), 0);
}

#[test]
fn should_exclude_sessions_without_project_path_when_filtering() {
    let dir = TempDir::new().unwrap();
    create_fixture(&dir, "with-project.jsonl", Some("/projects/alpha"));
    create_fixture(&dir, "no-project.jsonl", None);

    let adapter = TestAdapter::new("test-agent", dir.path().to_path_buf());
    let manager = ConversationManager::new(vec![Box::new(adapter)]);
    manager.scan_all(None).unwrap();

    let all = manager.list(ListScope::All, None).unwrap();
    assert_eq!(all.len(), 2);

    let filtered = manager
        .list(
            ListScope::Project(&ProjectScope::for_test(&["/projects/alpha"])),
            None,
        )
        .unwrap();
    assert_eq!(filtered.len(), 1);
    assert_eq!(filtered[0].project_path.as_deref(), Some("/projects/alpha"));
}

#[test]
fn should_page_list_with_has_more() {
    let dir = TempDir::new().unwrap();
    // Distinct names so three sessions land in cache.
    create_fixture(&dir, "s1.jsonl", Some("/projects/p"));
    create_fixture(&dir, "s2.jsonl", Some("/projects/p"));
    create_fixture(&dir, "s3.jsonl", Some("/projects/p"));

    let adapter = TestAdapter::new("test-agent", dir.path().to_path_buf());
    let manager = ConversationManager::new(vec![Box::new(adapter)]);
    manager.scan_all(None).unwrap();

    let page0 = manager
        .list_page(
            ListScope::Project(&ProjectScope::for_test(&["/projects/p"])),
            None,
            0,
            2,
        )
        .unwrap();
    assert_eq!(page0.items.len(), 2);
    assert_eq!(page0.total, 3);
    assert_eq!(page0.offset, 0);
    assert_eq!(page0.limit, 2);
    assert!(page0.has_more);

    let page1 = manager
        .list_page(
            ListScope::Project(&ProjectScope::for_test(&["/projects/p"])),
            None,
            2,
            2,
        )
        .unwrap();
    assert_eq!(page1.items.len(), 1);
    assert_eq!(page1.total, 3);
    assert!(!page1.has_more);

    // limit=0 returns all remaining from offset.
    let all = manager
        .list_page(
            ListScope::Project(&ProjectScope::for_test(&["/projects/p"])),
            None,
            0,
            0,
        )
        .unwrap();
    assert_eq!(all.items.len(), 3);
    assert!(!all.has_more);
}

/// 单元过滤：仓内 worktree（用户约定 `.worktrees/<name>`）与主仓根**重叠**，
/// 项目级前缀包含会把两个单元串起来；单元级入口按「最深根胜出」归属。
/// 对级夹具与生产同源：`list_linked_worktree_roots` 只产出 linked 单元根（主工作树已被剔除）。
#[test]
fn unit_scope_splits_main_and_in_repo_worktree_sessions() {
    let dir = TempDir::new().unwrap();
    create_fixture(&dir, "main.jsonl", Some("/projects/p"));
    create_fixture(&dir, "wt.jsonl", Some("/projects/p/.worktrees/dev"));

    let adapter = TestAdapter::new("test-agent", dir.path().to_path_buf());
    let manager = ConversationManager::new(vec![Box::new(adapter)]);
    manager.scan_all(None).unwrap();

    // 项目级（History 面板）仍看到两个单元。
    let project = manager
        .list_page(
            ListScope::Project(&ProjectScope::for_test(&["/projects/p"])),
            None,
            0,
            0,
        )
        .unwrap();
    assert_eq!(project.items.len(), 2);

    let main = UnitScope::new(
        "/projects/p",
        vec!["/projects/p/.worktrees/dev".to_string()],
        PathAlphabet::Host,
    );
    let main_page = manager
        .list_page(ListScope::Unit(&main), None, 0, 0)
        .unwrap();
    assert_eq!(main_page.items.len(), 1, "主仓单元不得命中 worktree 会话");
    assert_eq!(
        main_page.items[0].project_path.as_deref(),
        Some("/projects/p")
    );

    // worktree 单元：linked 清单里只有与它同级的其它 worktree（主工作树不在其中）。
    let worktree = UnitScope::new(
        "/projects/p/.worktrees/dev",
        vec!["/projects/p/.worktrees/feat".to_string()],
        PathAlphabet::Host,
    );
    let wt_page = manager
        .list_page(ListScope::Unit(&worktree), None, 0, 0)
        .unwrap();
    assert_eq!(wt_page.items.len(), 1, "worktree 单元不得命中主仓会话");
    assert_eq!(
        wt_page.items[0].project_path.as_deref(),
        Some("/projects/p/.worktrees/dev")
    );
}

/// 默认布局（worktree 在项目根之外）：主仓单元**不得**列出 worktree 会话，
/// 也不能因为项目级前缀没命中就把它们算进来 —— 归属由单元根决定，与项目根无关。
#[test]
fn unit_scope_keeps_out_of_repo_worktree_sessions_apart() {
    let dir = TempDir::new().unwrap();
    create_fixture(&dir, "main.jsonl", Some("/projects/p"));
    create_fixture(&dir, "wt.jsonl", Some("/home/.neeko/worktrees/dev"));

    let adapter = TestAdapter::new("test-agent", dir.path().to_path_buf());
    let manager = ConversationManager::new(vec![Box::new(adapter)]);
    manager.scan_all(None).unwrap();

    let main = UnitScope::new(
        "/projects/p",
        vec!["/home/.neeko/worktrees/dev".to_string()],
        PathAlphabet::Host,
    );
    let page = manager
        .list_page(ListScope::Unit(&main), None, 0, 0)
        .unwrap();
    assert_eq!(page.items.len(), 1);
    assert_eq!(page.items[0].project_path.as_deref(), Some("/projects/p"));

    let worktree = UnitScope::new("/home/.neeko/worktrees/dev", vec![], PathAlphabet::Host);
    let page = manager
        .list_page(ListScope::Unit(&worktree), None, 0, 0)
        .unwrap();
    assert_eq!(page.items.len(), 1);
    assert_eq!(
        page.items[0].project_path.as_deref(),
        Some("/home/.neeko/worktrees/dev")
    );
}

/// 生成 tests fixture：每行一条消息（TestAdapter 直读 content/timestamp）。
fn write_fixture(dir: &Path, name: &str, count: u32) -> PathBuf {
    let path = dir.join(name);
    let mut body = String::new();
    for i in 0..count {
        body.push_str(&format!(
            r#"{{"role":"user","content":"m{i}","timestamp":{}}}"#,
            1_700_000_000_000i64 + i64::from(i)
        ));
        body.push('\n');
    }
    std::fs::write(&path, body).unwrap();
    path
}

/// 工具调用清单有上限：计数保持精确，清单截断并打标（红线 4）。
#[test]
fn should_cap_tool_call_list_but_keep_exact_count() {
    let mut blocks = Vec::new();
    for i in 0..(MAX_TOOL_CALL_REFS + 5) {
        blocks.push(
            serde_json::from_value(serde_json::json!({
                "type": "toolUse",
                "id": format!("c{i}"),
                "name": "Bash",
                "input": { "command": "ls" }
            }))
            .expect("valid block"),
        );
    }
    let messages = vec![ConversationMessage {
        role: "assistant".into(),
        content: "many tools".into(),
        blocks,
        model: None,
        timestamp: 0,
        seq: 0,
    }];

    let stats = summarize_transcript(&messages);
    assert_eq!(stats.tool_calls as usize, MAX_TOOL_CALL_REFS + 5);
    assert_eq!(stats.tool_call_list.len(), MAX_TOOL_CALL_REFS);
    assert!(stats.tool_call_list_truncated);
}

/// 非 ASCII / 大小写混排时片段不能错位（`to_lowercase` 会改变字节长度）。
#[test]
fn should_snippet_non_ascii_matches_without_corruption() {
    let dir = TempDir::new().unwrap();
    let path = dir.path().join("unicode.jsonl");
    let body = [
        r#"{"role":"user","content":"İstanbul 会话：请 ROTATE 这个密钥","timestamp":1}"#,
        r#"{"role":"assistant","content":"已按 rotate 处理","timestamp":2}"#,
    ]
    .join("\n");
    std::fs::write(&path, format!("{body}\n")).unwrap();

    let manager = ConversationManager::new(vec![Box::new(TestAdapter::new(
        "pi",
        dir.path().to_path_buf(),
    ))]);
    manager.scan_all(None).unwrap();
    let id = manager.list(ListScope::All, None).unwrap()[0].id.clone();

    let hits = manager.search_messages(&id, "rotate").unwrap();
    assert_eq!(
        hits.len(),
        2,
        "case-insensitive match on both turns: {hits:?}"
    );
    assert!(
        hits[0].snippet.contains("ROTATE"),
        "snippet={:?}",
        hits[0].snippet
    );
    assert!(
        hits[0].snippet.contains("İstanbul") || hits[0].snippet.contains("会话"),
        "snippet must keep neighbouring text: {:?}",
        hits[0].snippet
    );
}

/// 尾页起点：方向相反、同样至少 1 条。
#[test]
fn should_compute_tail_page_start() {
    let messages: Vec<ConversationMessage> = (0..900u32)
        .map(|i| message_of(i, format!("m{i}")))
        .collect();
    assert_eq!(page_start_from_end(&messages, messages.len()), 100);
    assert_eq!(page_start_from_end(&messages, 300), 0);
    assert_eq!(page_start_from_end(&messages, 0), 0);

    let huge = vec![message_of(0, "x".repeat(MESSAGE_PAGE_BYTE_BUDGET * 2))];
    assert_eq!(page_start_from_end(&huge, 1), 0);
}

fn write_rich_fixture(dir: &Path, name: &str) -> PathBuf {
    let path = dir.join(name);
    let body = [
            r#"{"role":"user","content":"please run the tests","timestamp":1700000000001}"#,
            r#"{"role":"assistant","content":"running","timestamp":1700000000002,"blocks":[{"type":"thinking","thinking":"plan"},{"type":"toolUse","id":"c1","name":"Bash","input":{"command":"pnpm test"}}]}"#,
            r#"{"role":"assistant","content":"also read","timestamp":1700000000003,"blocks":[{"type":"toolUse","id":"c2","name":"Read","input":{"file_path":"src/lib.rs"}}]}"#,
            r#"{"role":"user","content":"thanks, run the tests again","timestamp":1700000000004}"#,
        ]
        .join("\n");
    std::fs::write(&path, format!("{body}\n")).unwrap();
    path
}

#[test]
fn should_report_stats_from_backend() {
    let dir = TempDir::new().unwrap();
    write_rich_fixture(dir.path(), "stats.jsonl");
    let manager = ConversationManager::new(vec![Box::new(TestAdapter::new(
        "pi",
        dir.path().to_path_buf(),
    ))]);
    manager.scan_all(None).unwrap();
    let id = manager.list(ListScope::All, None).unwrap()[0].id.clone();

    let stats = manager.conversation_stats(&id).unwrap();
    assert_eq!(stats.total_messages, 4);
    assert_eq!(stats.tool_calls, 2);
    assert_eq!(stats.thinking_count, 1);
    assert_eq!(
        stats.unique_tools,
        vec!["Bash".to_string(), "Read".to_string()]
    );
    assert_eq!(stats.tool_call_list[0].seq, 1);
    assert_eq!(stats.tool_call_list[0].block_idx, 1);
    assert_eq!(stats.tool_call_list[0].summary, "pnpm test");
    assert_eq!(stats.tool_call_list[1].summary, "src/lib.rs");
    assert!(!stats.tool_call_list_truncated);
}

#[test]
fn should_search_messages_without_returning_bodies() {
    let dir = TempDir::new().unwrap();
    write_rich_fixture(dir.path(), "search.jsonl");
    let manager = ConversationManager::new(vec![Box::new(TestAdapter::new(
        "pi",
        dir.path().to_path_buf(),
    ))]);
    manager.scan_all(None).unwrap();
    let id = manager.list(ListScope::All, None).unwrap()[0].id.clone();

    let hits = manager.search_messages(&id, "TESTS").unwrap();
    assert_eq!(hits.len(), 2, "case-insensitive match on both user turns");
    assert_eq!(hits[0].seq, 0);
    assert_eq!(hits[1].seq, 3);
    assert!(hits[0].snippet.contains("tests"));
    assert!(hits[0].snippet.len() < 200, "snippet must stay short");

    assert!(manager.search_messages(&id, "   ").unwrap().is_empty());
    assert!(manager
        .search_messages(&id, "no-such-text")
        .unwrap()
        .is_empty());
}

#[test]
fn should_summarise_tool_calls_like_the_frontend() {
    let args = |value: serde_json::Value| value;
    assert_eq!(
        tool_call_summary("Read", &args(serde_json::json!({ "file_path": "a.rs" }))),
        "a.rs"
    );
    assert_eq!(
        tool_call_summary("Edit", &args(serde_json::json!({ "path": "b.rs" }))),
        "b.rs"
    );
    assert_eq!(
        tool_call_summary("Bash", &args(serde_json::json!({ "command": "pnpm test" }))),
        "pnpm test"
    );
    assert_eq!(
        tool_call_summary("Grep", &args(serde_json::json!({ "pattern": "useEffect" }))),
        "useEffect"
    );
    assert_eq!(
        tool_call_summary("CustomTool", &args(serde_json::json!({ "a": 1 }))),
        r#"{"a":1}"#
    );
    // 超长摘要按字符边界截断（不 panic、不切坏 UTF-8）
    let long = tool_call_summary(
        "Bash",
        &args(serde_json::json!({ "command": "x".repeat(500) })),
    );
    assert!(long.chars().count() <= 123, "got {long}");
    assert!(long.ends_with("..."));
}

#[test]
fn should_page_from_the_tail() {
    let dir = TempDir::new().unwrap();
    write_fixture(dir.path(), "tail.jsonl", 900);
    let manager = ConversationManager::new(vec![Box::new(TestAdapter::new(
        "pi",
        dir.path().to_path_buf(),
    ))]);
    manager.scan_all(None).unwrap();
    let id = manager.list(ListScope::All, None).unwrap()[0].id.clone();

    let tail = manager.get_messages_page_from_end(&id, 0).unwrap();
    assert_eq!(tail.total, 900);
    assert!(tail.has_more, "earlier messages still exist");
    assert_eq!(
        tail.items.last().map(|m| m.content.clone()),
        Some("m899".to_string())
    );

    let earlier = manager
        .get_messages_page_from_end(&id, u32::try_from(tail.items.len()).unwrap())
        .unwrap();
    assert_eq!(earlier.offset, 0);
    assert!(!earlier.has_more);
    // 两页拼起来正好覆盖全部，且无重叠
    assert_eq!(earlier.items.len() + tail.items.len(), 900);
    assert_eq!(earlier.items.last().map(|m| m.seq), Some(99));
}

/// 红线 4 端到端：分页拼接 = 全量，且各项分页元信息自洽。
#[test]
fn should_page_messages_end_to_end() {
    let dir = TempDir::new().unwrap();
    write_fixture(dir.path(), "s1.jsonl", 900);
    let manager = ConversationManager::new(vec![Box::new(TestAdapter::new(
        "pi",
        dir.path().to_path_buf(),
    ))]);
    manager.scan_all(None).unwrap();
    let id = manager.list(ListScope::All, None).unwrap()[0].id.clone();

    let full = manager.get_messages(&id).unwrap();
    assert_eq!(full.len(), 900);

    let mut offset = 0u32;
    let mut assembled = Vec::new();
    loop {
        let page = manager.get_messages_page(&id, offset).unwrap();
        assert_eq!(page.total, 900);
        assert!(page.limit >= 1, "each page must make progress");
        assembled.extend(page.items.clone());
        if !page.has_more {
            break;
        }
        offset = page.offset + page.limit;
    }
    assert_eq!(assembled.len(), full.len());
    assert_eq!(
        assembled.iter().map(|m| m.seq).collect::<Vec<_>>(),
        full.iter().map(|m| m.seq).collect::<Vec<_>>()
    );
}

/// 分页只解析一次：否则每一页都要重读整份会话（实测 7 页 = 7 次全量解析）。
#[test]
fn should_parse_transcript_once_across_pages() {
    let dir = TempDir::new().unwrap();
    write_fixture(dir.path(), "s2.jsonl", 900);
    let counter = std::sync::Arc::new(std::sync::atomic::AtomicUsize::new(0));
    let manager = ConversationManager::new(vec![Box::new(
        TestAdapter::new("pi", dir.path().to_path_buf()).counting(counter.clone()),
    )]);
    manager.scan_all(None).unwrap();
    let id = manager.list(ListScope::All, None).unwrap()[0].id.clone();

    let _ = manager.get_messages_page(&id, 0).unwrap();
    let _ = manager.get_messages_page(&id, 800).unwrap();
    assert_eq!(counter.load(std::sync::atomic::Ordering::Relaxed), 1);
}

/// 文件增长后缓存必须失效（会话文件是 append-only，页面不能读到旧正文）。
#[test]
fn should_invalidate_transcript_cache_when_file_grows() {
    let dir = TempDir::new().unwrap();
    let path = write_fixture(dir.path(), "s3.jsonl", 3);
    let counter = std::sync::Arc::new(std::sync::atomic::AtomicUsize::new(0));
    let manager = ConversationManager::new(vec![Box::new(
        TestAdapter::new("pi", dir.path().to_path_buf()).counting(counter.clone()),
    )]);
    manager.scan_all(None).unwrap();
    let id = manager.list(ListScope::All, None).unwrap()[0].id.clone();

    assert_eq!(manager.get_messages_page(&id, 0).unwrap().total, 3);

    let mut extra = std::fs::OpenOptions::new()
        .append(true)
        .open(&path)
        .unwrap();
    use std::io::Write;
    for i in 3..5 {
        writeln!(
            extra,
            r#"{{"role":"user","content":"m{i}","timestamp":{}}}"#,
            1_700_000_000_000i64 + i64::from(i)
        )
        .unwrap();
    }
    drop(extra);

    assert_eq!(manager.get_messages_page(&id, 0).unwrap().total, 5);
    assert_eq!(counter.load(std::sync::atomic::Ordering::Relaxed), 2);
}

fn message_of(seq: u32, content: String) -> ConversationMessage {
    ConversationMessage {
        role: if seq.is_multiple_of(2) {
            "user".into()
        } else {
            "assistant".into()
        },
        content,
        blocks: Vec::new(),
        model: None,
        timestamp: i64::from(seq),
        seq,
    }
}

/// 红线 4：单页条数上限守住传输边界。
#[test]
fn should_cap_page_by_item_limit() {
    let count = saturating_count(MESSAGE_PAGE_MAX_ITEMS) + 100;
    let messages: Vec<ConversationMessage> =
        (0..count).map(|i| message_of(i, format!("m{i}"))).collect();
    assert_eq!(page_end(&messages, 0), MESSAGE_PAGE_MAX_ITEMS);
    assert_eq!(page_end(&messages, MESSAGE_PAGE_MAX_ITEMS), messages.len());
}

/// 超大单条消息也必须成页（否则 offset 不前进，前端会死循环）。
#[test]
fn should_keep_at_least_one_message_per_page() {
    let huge = "x".repeat(MESSAGE_PAGE_BYTE_BUDGET * 2);
    let messages = vec![message_of(0, huge), message_of(1, "small".into())];
    assert_eq!(page_end(&messages, 0), 1);
    assert_eq!(page_end(&messages, 1), 2);
}

#[test]
fn should_respect_byte_budget() {
    // 每条 ~4KB → 预算（1.5MB）先于条数上限（800）触发
    let body = "y".repeat(4000);
    let messages: Vec<ConversationMessage> =
        (0..2000u32).map(|i| message_of(i, body.clone())).collect();
    let end = page_end(&messages, 0);
    assert!(end > 1, "budget must allow more than one message");
    assert!(end < MESSAGE_PAGE_MAX_ITEMS, "byte budget must bind first");
}

#[test]
fn should_clamp_offset_past_end() {
    let messages = vec![message_of(0, "only".into())];
    assert_eq!(page_end(&messages, 5), 1);
    assert_eq!(page_end(&[], 0), 0);
}

/// 回归：首条用户消息带图片引用时，标题不得退化成图片 blob URI 或 `[Image #N]` 占位符。
///
/// 判据侧（`admit` → `clean`）负责剥离图片引用；这里钉住的是**历史列表这条路径**
/// 也走同一份判据（否则实时侧栏干净、History 里却是一串 `file://`）。
#[test]
fn should_not_leak_image_reference_into_title() {
    let placeholder = resolve_title(
        &[TitleCandidate::Prompt(
            "[Image #1] \n\n历史会话中显示的不是标题而是一串ID",
        )],
        "pi",
        "01a187b7-f5da",
    );
    assert_eq!(placeholder, "历史会话中显示的不是标题而是一串ID");

    let expanded = resolve_title(
        &[TitleCandidate::Prompt(
            "[[Image #1]](file:///Users/t/.pi/agent/image-view/blobs/32b9.png)\n\n同一个问题",
        )],
        "pi",
        "01a187b7-f5da",
    );
    assert_eq!(expanded, "同一个问题");
    assert!(!expanded.contains("file://"));
}

/// 回归：纯图片回合不能作为标题素材，必须继续落到兜底。
#[test]
fn should_fall_back_when_first_message_is_image_only() {
    let title = resolve_title(
        &[TitleCandidate::Prompt("[Image #1]")],
        "pi",
        "01a187b7-f5da",
    );
    assert_eq!(title, "pi 01a187b7");
}

/// **两条路径同一份判据**：实时侧栏判负的字符串，历史列表也必须判负。
///
/// 反证：把 `resolve_title` 改回 `normalize_session_text` 自挑，本用例立刻红 ——
/// 那正是「同一台机器上侧栏拒绝 `claude`、历史列表显示 `claude`」的成因。
#[test]
fn history_and_live_paths_share_one_verdict() {
    for raw in ["claude", "Terminal 3", "/Users/x/neeko", "ready"] {
        let via_history =
            resolve_title(&[TitleCandidate::CliNative(raw)], "claude-code", "abcdef12");
        assert_eq!(
            via_history, "claude-code abcdef12",
            "{raw:?} 在历史列表被当成了标题（应与实时侧栏一致：判负后落兜底）"
        );
        assert_eq!(
            crate::common::agent::title::admit(
                crate::common::agent::title::TitleSource::Native,
                raw,
                Some("claude-code")
            ),
            None,
            "{raw:?} 在实时侧栏必须判负"
        );
    }
}

// ── delete（三态删除能力）────────────────────────────────────────────────
//
// 每条用例的「变异验证」写在注释里：把被测实现改回去必须变红。

/// 扫描期把 adapter 的能力位写进 meta（R1.2：UI 零查询）。
///
/// 变异验证：`build_conversation_meta` 里删掉 `delete_support: adapter.delete_support()`
/// （改回默认值）→ 本用例红。
#[test]
fn should_record_delete_support_during_scan() {
    let dir = TempDir::new().unwrap();
    create_fixture(&dir, "session-1.jsonl", Some("/projects/test"));

    let adapter =
        TestAdapter::new("test-agent", dir.path().to_path_buf()).with_delete(TestDelete::Storage);
    let manager = ConversationManager::new(vec![Box::new(adapter)]);
    manager.scan_all(None).unwrap();

    let list = manager.list(ListScope::All, None).unwrap();
    assert_eq!(list.len(), 1);
    assert_eq!(list[0].delete_support, SessionDeleteSupport::Storage);
}

/// 不存在的 id → `NotFound`，且**磁盘没有任何变化**（AC6）。
///
/// 变异验证：把 `delete` 开头的缓存查询改成「从磁盘反查路径」→ 本用例仍绿但
/// `delete_unknown_id...` 的 `assert!(file.exists())` 会暴露被触碰的痕迹；
/// 把错误改成 `AppError::Unknown` → 第一条断言红。
#[tokio::test]
async fn should_return_not_found_without_touching_disk_for_unknown_id() {
    let dir = TempDir::new().unwrap();
    let fixture = create_fixture(&dir, "session-1.jsonl", Some("/projects/test"));

    let adapter =
        TestAdapter::new("test-agent", dir.path().to_path_buf()).with_delete(TestDelete::Storage);
    let manager = ConversationManager::new(vec![Box::new(adapter)]);
    manager.scan_all(None).unwrap();

    let err = manager
        .delete("test-agent:does-not-exist")
        .await
        .expect_err("unknown id must fail");
    assert!(
        matches!(err, AppError::NotFound(_)),
        "expected NotFound, got {err:?}"
    );
    assert!(fixture.exists(), "no disk write allowed for unknown id");
}

/// 缓存被污染（路径指到 session_root 之外）→ 拒绝执行，文件保持原样（R2.4）。
///
/// 这里同时有词法防线（`is_owned_path`）与真实路径防线（`delete_path` 的
/// strip_prefix + canonicalize），所以**单独删掉任一层本用例仍绿** —— 冗余是故意的
/// （词法防线是唯一对 `Native` 生效的那层，见下一个用例）。真正的红点是把两层都去掉：
/// 那时 `victim` 会被真删。
#[tokio::test]
async fn should_refuse_to_delete_path_outside_session_root() {
    let dir = TempDir::new().unwrap();
    let root = dir.path().join("sessions");
    std::fs::create_dir_all(&root).unwrap();
    let sessions = TempDir::new_in(&root).unwrap();
    let fixture = create_fixture(&sessions, "session-1.jsonl", Some("/projects/test"));

    let outside = TempDir::new().unwrap();
    let victim = outside.path().join("victim.jsonl");
    std::fs::write(&victim, "{}\n").unwrap();

    let adapter = TestAdapter::new("test-agent", root.clone()).with_delete(TestDelete::Storage);
    let manager = ConversationManager::new(vec![Box::new(adapter)]);
    manager.scan_all(None).unwrap();

    // 污染缓存：把已登记会话的文件路径改到根之外。
    let id = manager.list(ListScope::All, None).unwrap()[0].id.clone();
    {
        let mut cache = manager.cache.lock().unwrap();
        cache.get_mut(&id).unwrap().file_path = victim.clone();
    }

    let err = manager.delete(&id).await.expect_err("must refuse escape");
    assert!(
        matches!(err, AppError::InvalidInput(_)),
        "expected InvalidInput, got {err:?}"
    );
    assert!(victim.exists(), "must not delete outside session_root");
    assert!(fixture.exists());
}

/// **只有词法防线能拦住的分支**：`Native` 委派不碰磁盘，因此没有 `delete_path`
/// 做第二层校验 —— 缓存路径越界时，CLI 绝不能被执行。
///
/// 变异验证：删掉 `delete` 里的 `is_owned_path` 判定 → 假 CLI 被执行，
/// argv 日志出现、本用例红。
#[cfg(unix)]
#[tokio::test]
async fn should_never_run_native_cli_when_cached_path_escapes_root() {
    use std::os::unix::fs::PermissionsExt;

    let dir = TempDir::new().unwrap();
    let root = dir.path().join("sessions");
    std::fs::create_dir_all(&root).unwrap();
    let sessions = TempDir::new_in(&root).unwrap();
    create_fixture(&sessions, "session-1.jsonl", Some("/projects/test"));

    let log = dir.path().join("argv.log");
    let fake = dir.path().join("fake-codex");
    std::fs::write(
        &fake,
        format!(
            "#!/bin/sh\nprintf '%s' \"$*\" > '{}'\nexit 0\n",
            log.display()
        ),
    )
    .unwrap();
    std::fs::set_permissions(&fake, std::fs::Permissions::from_mode(0o755)).unwrap();

    let adapter =
        TestAdapter::new("test-agent", root.clone()).with_delete(TestDelete::Native(vec![
            fake.to_string_lossy().to_string(),
            "delete".to_string(),
        ]));
    let manager = ConversationManager::new(vec![Box::new(adapter)]);
    manager.scan_all(None).unwrap();

    let id = manager.list(ListScope::All, None).unwrap()[0].id.clone();
    {
        let mut cache = manager.cache.lock().unwrap();
        cache.get_mut(&id).unwrap().file_path = dir.path().join("elsewhere.jsonl");
    }

    let err = manager.delete(&id).await.expect_err("must refuse escape");
    assert!(
        matches!(err, AppError::InvalidInput(_)),
        "expected InvalidInput, got {err:?}"
    );
    assert!(!log.exists(), "native CLI must not run for an escaped path");
}

/// `Storage` 单文件：删掉文件、列表立刻消失、正文缓存不再命中。
///
/// 变异验证：把 `cache.remove` 挪到执行前（乐观移除）→ 上一个失败用例的
/// `list` 断言变绿在这里就露馅；删掉 `cache.remove` → 本用例红。
#[tokio::test]
async fn should_delete_single_file_and_forget_it() {
    let dir = TempDir::new().unwrap();
    let fixture = create_fixture(&dir, "session-1.jsonl", Some("/projects/test"));

    let adapter =
        TestAdapter::new("test-agent", dir.path().to_path_buf()).with_delete(TestDelete::Storage);
    let manager = ConversationManager::new(vec![Box::new(adapter)]);
    manager.scan_all(None).unwrap();
    let id = manager.list(ListScope::All, None).unwrap()[0].id.clone();
    // 先让正文缓存装上这份会话，验证删除后不会命中。
    assert_eq!(manager.get_messages(&id).unwrap().len(), 3);

    manager.delete(&id).await.expect("delete should succeed");

    assert!(!fixture.exists(), "session file must be gone");
    assert!(
        manager.list(ListScope::All, None).unwrap().is_empty(),
        "cache must drop it"
    );
    assert!(
        manager.get_messages(&id).is_err(),
        "transcript cache must not resurrect a deleted conversation"
    );
}

/// `Storage` 多目标：兄弟文件一起删；**缺失的兄弟文件跳过**（幂等）。
///
/// 变异验证：把 `remove_storage_targets` 的 `Err(AppError::NotFound(_))` 分支
/// 改成 `return Err(..)` → 本用例红（reasonix 老会话没有 events 文件时删不掉）。
#[tokio::test]
async fn should_delete_sibling_files_and_skip_missing_ones() {
    let dir = TempDir::new().unwrap();
    let fixture = create_fixture(&dir, "20260101-abc.jsonl", Some("/projects/test"));
    let events = dir.path().join("20260101-abc.events.jsonl");
    std::fs::write(&events, "{}\n").unwrap();

    let adapter = TestAdapter::new("test-agent", dir.path().to_path_buf()).with_delete(
        TestDelete::StorageWithSiblings(vec![
            ".events.jsonl",
            ".jsonl.meta", // 故意不存在
        ]),
    );
    let manager = ConversationManager::new(vec![Box::new(adapter)]);
    manager.scan_all(None).unwrap();
    let id = manager.list(ListScope::All, None).unwrap()[0].id.clone();

    manager.delete(&id).await.expect("delete should succeed");

    assert!(!fixture.exists());
    assert!(!events.exists(), "sibling event log must be removed too");
}

/// `Native` 委派：真跑一个**假二进制**，断言 argv 被如实送达且退出码 0 → 成功。
///
/// 不真跑 codex / opencode（不可逆且 CI 没装）；这里用临时脚本记录 argv，
/// 与 pi 的 `command_capability_matches_each_transports_reality` 同一手法。
///
/// 变异验证：把 `run_native_delete` 换成「直接按 `delete_targets` 删文件」→
/// argv 日志不存在 → 红。
#[cfg(unix)]
#[tokio::test]
async fn should_delegate_native_delete_to_the_declared_argv() {
    use std::os::unix::fs::PermissionsExt;

    let dir = TempDir::new().unwrap();
    create_fixture(&dir, "session-1.jsonl", Some("/projects/test"));

    let fake = dir.path().join("fake-codex");
    let log = dir.path().join("argv.log");
    let script = format!(
        "#!/bin/sh\nprintf '%s' \"$*\" > '{}'\nexit 0\n",
        log.display()
    );
    std::fs::write(&fake, script).unwrap();
    std::fs::set_permissions(&fake, std::fs::Permissions::from_mode(0o755)).unwrap();

    let adapter = TestAdapter::new("test-agent", dir.path().to_path_buf()).with_delete(
        TestDelete::Native(vec![
            fake.to_string_lossy().to_string(),
            "delete".to_string(),
            "abc123".to_string(),
        ]),
    );
    let manager = ConversationManager::new(vec![Box::new(adapter)]);
    manager.scan_all(None).unwrap();
    let id = manager.list(ListScope::All, None).unwrap()[0].id.clone();

    manager
        .delete(&id)
        .await
        .expect("native delete should succeed");

    assert_eq!(
        std::fs::read_to_string(&log).expect("fake CLI must have been executed"),
        "delete abc123",
        "argv must reach the CLI unchanged (no shell re-quoting)"
    );
    assert!(manager.list(ListScope::All, None).unwrap().is_empty());
}

/// `Native` 失败分支：进程起不来 → `AppError::Io`，且缓存**未**移除（AC7）。
///
/// 变异验证：把 `Err(ExecError::Io(e))` 分支改成 `Ok(())`（或把失败吞掉）→ 红。
#[tokio::test]
async fn should_keep_cache_when_native_delete_cannot_start() {
    let dir = TempDir::new().unwrap();
    create_fixture(&dir, "session-1.jsonl", Some("/projects/test"));

    let adapter = TestAdapter::new("test-agent", dir.path().to_path_buf()).with_delete(
        TestDelete::Native(vec![
            "definitely-not-a-real-binary-neeko-delete-test".to_string(),
            "delete".to_string(),
            "abc123".to_string(),
        ]),
    );
    let manager = ConversationManager::new(vec![Box::new(adapter)]);
    manager.scan_all(None).unwrap();
    let id = manager.list(ListScope::All, None).unwrap()[0].id.clone();

    let err = manager
        .delete(&id)
        .await
        .expect_err("must not fake success");
    assert!(matches!(err, AppError::Io(_)), "expected Io, got {err:?}");
    assert_eq!(
        manager.list(ListScope::All, None).unwrap().len(),
        1,
        "failure must not optimistically drop the row"
    );
}

/// `Native` 非零退出 → `AppError::Agent` 且带 stderr 尾部（可归因）。
///
/// 变异验证：把 `CommandFailed` 分支的 stderr 去掉 → 第二条断言红。
#[cfg(unix)]
#[tokio::test]
async fn should_report_stderr_tail_when_native_delete_exits_nonzero() {
    use std::os::unix::fs::PermissionsExt;

    let dir = TempDir::new().unwrap();
    create_fixture(&dir, "session-1.jsonl", Some("/projects/test"));

    let fake = dir.path().join("fake-opencode");
    std::fs::write(
        &fake,
        "#!/bin/sh\necho 'no such session: abc123' >&2\nexit 7\n",
    )
    .unwrap();
    std::fs::set_permissions(&fake, std::fs::Permissions::from_mode(0o755)).unwrap();

    let adapter =
        TestAdapter::new("test-agent", dir.path().to_path_buf()).with_delete(TestDelete::Native(
            vec![fake.to_string_lossy().to_string(), "session".to_string()],
        ));
    let manager = ConversationManager::new(vec![Box::new(adapter)]);
    manager.scan_all(None).unwrap();
    let id = manager.list(ListScope::All, None).unwrap()[0].id.clone();

    let err = manager
        .delete(&id)
        .await
        .expect_err("nonzero exit is a failure");
    match &err {
        AppError::Agent(msg) => {
            assert!(
                msg.contains("exit 7"),
                "message must carry the exit code: {msg}"
            );
            assert!(
                msg.contains("no such session: abc123"),
                "message must carry stderr: {msg}"
            );
        }
        other => panic!("expected Agent error, got {other:?}"),
    }
    assert_eq!(manager.list(ListScope::All, None).unwrap().len(), 1);
}

/// `Unsupported`：没有安全路径时明确拒绝，不猜、不降级成删文件。
///
/// 变异验证：把默认 `delete_support` 改成 `Storage` → 本用例红。
#[tokio::test]
async fn should_reject_deletion_when_adapter_is_unsupported() {
    let dir = TempDir::new().unwrap();
    let fixture = create_fixture(&dir, "session-1.jsonl", Some("/projects/test"));

    let adapter = TestAdapter::new("test-agent", dir.path().to_path_buf());
    let manager = ConversationManager::new(vec![Box::new(adapter)]);
    manager.scan_all(None).unwrap();
    let id = manager.list(ListScope::All, None).unwrap()[0].id.clone();

    let err = manager
        .delete(&id)
        .await
        .expect_err("unsupported must fail");
    assert!(
        matches!(err, AppError::Unsupported(_)),
        "expected Unsupported, got {err:?}"
    );
    assert!(fixture.exists());
}

/// stderr 尾部按字符边界截断（不能把 UTF-8 切成半个字符）。
///
/// 变异验证：把 `is_char_boundary` 循环删掉 → 中文用例 panic / 断言红。
#[test]
fn should_truncate_stderr_tail_on_char_boundary() {
    let long = format!("{}{}", "x".repeat(500), "错误信息");
    let tail = stderr_tail(long.as_bytes(), 8);
    assert!(tail.starts_with('…'));
    // 8 字节只能装下 2 个汉字：截断点必须往前退到字符边界，不能切断字符。
    assert!(
        tail.ends_with("信息"),
        "tail must not split UTF-8: {tail:?}"
    );
    assert!(tail.len() <= 8 + '…'.len_utf8());

    assert_eq!(stderr_tail(b"  boom  ", 400), "boom");
}

/// 第 35 轮：hook 投影的标题回落源（纯内存，不扫盘）。
mod cached_title_for_native {
    use super::*;

    fn with_cached_meta(
        agent_id: &str,
        native_id: &str,
        title: &str,
        user_title: Option<&str>,
    ) -> ConversationManager {
        let manager = ConversationManager::new(vec![]);
        let id = format!("{agent_id}:{native_id}");
        let meta = ConversationMeta {
            id: id.clone(),
            native_session_id: native_id.to_string(),
            agent_id: agent_id.to_string(),
            title: title.to_string(),
            model: None,
            started_at: 0,
            updated_at: 0,
            message_count: 0,
            preview: String::new(),
            file_path: PathBuf::new(),
            project_path: None,
            user_title: user_title.map(str::to_string),
            tags: Vec::new(),
            supports_resume: false,
            delete_support: SessionDeleteSupport::Unsupported,
            team_member: false,
        };
        manager.cache.lock().unwrap().insert(id, meta);
        manager
    }

    /// 用户改名优先于 provider 标题。
    #[test]
    fn prefers_user_title_over_provider_title() {
        let manager = with_cached_meta("claude-code", "sess-1", "provider 标题", Some("我的名字"));
        assert_eq!(
            manager
                .cached_title_for_native("claude-code", "sess-1")
                .unwrap(),
            Some("我的名字".to_string())
        );
    }

    /// 没有用户改名时回落到 provider 标题，并 trim 空白。
    #[test]
    fn falls_back_to_provider_title_and_trims() {
        let manager = with_cached_meta("claude-code", "sess-1", "  Fix login bug  ", None);
        assert_eq!(
            manager
                .cached_title_for_native("claude-code", "sess-1")
                .unwrap(),
            Some("Fix login bug".to_string())
        );
    }

    /// 空标题不是名字：空白的 user_title 仍可回落到 provider，两者皆空则 None。
    #[test]
    fn blank_titles_are_not_names() {
        let manager = with_cached_meta("claude-code", "sess-1", "provider", Some("   "));
        assert_eq!(
            manager
                .cached_title_for_native("claude-code", "sess-1")
                .unwrap(),
            Some("provider".to_string())
        );
        let manager = with_cached_meta("claude-code", "sess-1", "   ", None);
        assert_eq!(
            manager
                .cached_title_for_native("claude-code", "sess-1")
                .unwrap(),
            None
        );
    }

    /// 缺 agent id / 缓存未命中（含 agent 不匹配）都返回 None，且**不触发扫描**。
    #[test]
    fn missing_agent_id_or_cache_miss_returns_none_without_scanning() {
        // 空 adapters：任何扫描都会 panic / 返回错误，因此这里通过即证明没有触盘。
        let manager = with_cached_meta("claude-code", "sess-1", "provider", None);
        assert_eq!(manager.cached_title_for_native("", "sess-1").unwrap(), None);
        assert_eq!(
            manager.cached_title_for_native("claude-code", "").unwrap(),
            None
        );
        assert_eq!(
            manager.cached_title_for_native("pi", "sess-1").unwrap(),
            None,
            "agent 不匹配不能靠猜命中"
        );
        assert_eq!(
            manager
                .cached_title_for_native("claude-code", "sess-404")
                .unwrap(),
            None
        );
    }
}

type RecordedTitles = Arc<Mutex<Vec<(String, String, String, TitleSource)>>>;

fn recording_title_observer() -> (ConversationTitleObserver, RecordedTitles) {
    let seen = Arc::new(Mutex::new(Vec::new()));
    let out = Arc::clone(&seen);
    let observer: ConversationTitleObserver = Arc::new(
        move |agent_id: &str, native_id: &str, title: &str, source: TitleSource| {
            out.lock().unwrap().push((
                agent_id.to_string(),
                native_id.to_string(),
                title.to_string(),
                source,
            ));
        },
    );
    (observer, seen)
}

#[test]
fn scan_reports_new_title_once_with_source() {
    let dir = TempDir::new().unwrap();
    let path = dir.path().join("native-1.jsonl");
    std::fs::write(
        &path,
        r#"{"role":"user","content":"first title","timestamp":1700000000000}"#,
    )
    .unwrap();
    let manager = ConversationManager::new(vec![Box::new(TestAdapter::new(
        "pi",
        dir.path().to_path_buf(),
    ))]);
    let (observer, seen) = recording_title_observer();
    manager.set_title_observer(Some(observer));
    manager.scan_all(None).unwrap();
    manager.scan_all(None).unwrap();
    let events = seen.lock().unwrap();
    assert_eq!(events.len(), 1, "same title re-scan must not re-notify");
    assert_eq!(
        events[0],
        (
            "pi".to_string(),
            "native-1".to_string(),
            "first title".to_string(),
            TitleSource::Native,
        )
    );
}

#[test]
fn placeholder_only_scan_does_not_notify_title_observer() {
    let dir = TempDir::new().unwrap();
    let path = dir.path().join("native-empty.jsonl");
    std::fs::write(
        &path,
        r#"{"role":"user","content":"","timestamp":1700000000000}"#,
    )
    .unwrap();
    let manager = ConversationManager::new(vec![Box::new(TestAdapter::new(
        "pi",
        dir.path().to_path_buf(),
    ))]);
    let (observer, seen) = recording_title_observer();
    manager.set_title_observer(Some(observer));
    manager.scan_all(None).unwrap();
    assert!(seen.lock().unwrap().is_empty());
}

#[test]
fn user_title_update_notifies_observer_as_user_source() {
    let dir = TempDir::new().unwrap();
    let path = dir.path().join("native-2.jsonl");
    std::fs::write(
        &path,
        r#"{"role":"user","content":"first title","timestamp":1700000000000}"#,
    )
    .unwrap();
    let manager = ConversationManager::new(vec![Box::new(TestAdapter::new(
        "pi",
        dir.path().to_path_buf(),
    ))]);
    manager.scan_all(None).unwrap();
    let id = manager.list(ListScope::All, None).unwrap()[0].id.clone();
    let (observer, seen) = recording_title_observer();
    manager.set_title_observer(Some(observer));
    manager
        .update_meta(&id, Some("我的会话".to_string()), None)
        .unwrap();
    manager
        .update_meta(&id, Some("我的会话".to_string()), None)
        .unwrap();
    let events = seen.lock().unwrap();
    assert_eq!(events.len(), 1);
    assert_eq!(events[0].2, "我的会话");
    assert_eq!(events[0].3, TitleSource::User);
}

#[test]
fn prompt_candidate_keeps_prompt_source_in_observation() {
    let dir = TempDir::new().unwrap();
    let adapter = TestAdapter::new("pi", dir.path().to_path_buf());
    let meta = meta_with("native-p1", None, Some("帮我修一下登录竞态"));
    let (conversation, admitted_source) =
        build_conversation_meta("pi", &adapter, meta, dir.path().join("native-p1.jsonl"));
    assert_eq!(admitted_source, Some(TitleSource::Prompt));

    let manager = ConversationManager::new(Vec::new());
    let (observer, seen) = recording_title_observer();
    manager.set_title_observer(Some(observer));
    manager
        .store_scanned_conversation(conversation, admitted_source)
        .unwrap();
    let events = seen.lock().unwrap();
    assert_eq!(events.len(), 1);
    assert_eq!(events[0].2, "帮我修一下登录竞态");
    assert_eq!(events[0].3, TitleSource::Prompt);
}

#[test]
fn meta_effective_title_rejects_placeholder_and_blank_user_title() {
    let dir = TempDir::new().unwrap();
    let adapter = TestAdapter::new("pi", dir.path().to_path_buf());
    let (mut conversation, _) = build_conversation_meta(
        "pi",
        &adapter,
        meta_with("native-x", None, None),
        dir.path().join("native-x.jsonl"),
    );
    assert!(meta_effective_title_with_source(&conversation).is_none());

    conversation.user_title = Some("   ".into());
    assert!(meta_effective_title_with_source(&conversation).is_none());

    conversation.user_title = Some("  我的命名  ".into());
    assert_eq!(
        meta_effective_title_with_source(&conversation),
        Some(("我的命名".to_string(), TitleSource::User))
    );
}
