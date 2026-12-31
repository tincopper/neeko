//! `CodexAdapter` 与 `AgentSessionAdapter` 实现：会话元数据解析（`parse_meta`）、
//! 正文消息入口（`parse_messages`）、原生 `resume` / `delete` 命令拼装。

use std::path::{Path, PathBuf};

use anyhow::{Context, Result};
use regex::Regex;

use crate::common::agent::descriptor;
use crate::conversation::adapter::{
    AgentSessionAdapter, ParsedMessage, ParsedMeta, SessionDeleteSupport,
};
use crate::conversation::adapters::{parse_timestamp, read_jsonl, saturating_count};
use crate::conversation::normalize::recent_messages_from;

use super::messages::{
    collect_chat_text_pairs, collect_codex_messages, looks_like_injected_context,
};
use super::titles::lookup_session_index_title;

/// Codex CLI 会话适配器
///
/// 会话格式：`~/.codex/sessions/YYYY/MM/DD/rollout-YYYY-MM-DDThh-mm-ss-<uuid>.jsonl`
///
/// 当前（2026）rollout 格式：
/// - `session_meta.payload`：`session_id` / `cwd` / 可选 title
/// - `response_item.payload`：
///   - `type=message` + `role` + `content: [{type: input_text|output_text, text}]`
///   - `type=function_call` / `function_call_output` / `reasoning` / …
/// - `event_msg.payload`：`user_message` / `agent_message`（用户可见摘要，可选）
///
/// 懒命名标题：`{CODEX_HOME}/session_index.jsonl` 行内 `id` → `thread_name`
/// （rollout 自身常无 title；与 orca session-scanner 对齐）
///
/// 兼容旧 fixture：`turn_context.payload.transcript`、`response_item.payload.delta`
///
/// 原生恢复：`codex resume <SESSION_ID>`
pub struct CodexAdapter;

/// Orca: skip internal worker/sub-agent transcripts (payload.source.subagent present).
fn is_codex_worker_session(session_payload: &serde_json::Value) -> bool {
    session_payload.pointer("/source/subagent").is_some()
}

impl AgentSessionAdapter for CodexAdapter {
    fn agent_id(&self) -> &str {
        "codex"
    }

    fn session_root(&self) -> PathBuf {
        // 路径事实的唯一来源：`common::agent::descriptor`（同一行里也声明着 hook 配置根，
        // 两处无法互相漂移）。
        descriptor::transcript_root(self.agent_id())
    }

    fn file_pattern(&self) -> &str {
        descriptor::file_pattern(self.agent_id())
    }

    #[allow(clippy::cast_possible_truncation)]
    fn parse_meta(&self, file_path: &Path) -> Result<ParsedMeta> {
        let entries = read_jsonl(file_path)?;
        let first = entries.first().context("Codex session file is empty")?;

        let session_meta = entries
            .iter()
            .find(|e| e.get("type").and_then(|v| v.as_str()) == Some("session_meta"));

        // Orca: skip internal worker / sub-agent transcripts in the same sessions tree.
        if let Some(meta) = session_meta {
            let payload = meta
                .get("payload")
                .cloned()
                .unwrap_or(serde_json::Value::Null);
            if is_codex_worker_session(&payload) {
                anyhow::bail!("skip: codex worker/subagent session");
            }
            // Also reject non-user thread sources when present (thread_source / threadSource).
            let thread_source = payload
                .get("thread_source")
                .or_else(|| payload.get("threadSource"))
                .and_then(|v| v.as_str());
            if matches!(thread_source, Some(s) if s != "user" && !s.is_empty()) {
                anyhow::bail!("skip: codex non-user thread_source={thread_source:?}");
            }
        }

        let native_session_id = session_meta
            .and_then(|e| {
                e.pointer("/payload/id")
                    .or_else(|| e.pointer("/payload/session_id"))
                    .and_then(|v| v.as_str())
            })
            .map(|s| s.to_string())
            .or_else(|| extract_codex_session_id_from_filename(file_path))
            .unwrap_or_else(|| {
                file_path
                    .file_stem()
                    .and_then(|s| s.to_str())
                    .unwrap_or("unknown")
                    .to_string()
            });

        // Title: meta title / thread_name → session_index.jsonl (lazy names) → first user (manager)
        let mut title = session_meta
            .and_then(|e| {
                e.pointer("/payload/title")
                    .or_else(|| e.pointer("/payload/thread_name"))
                    .or_else(|| e.pointer("/payload/threadName"))
            })
            .or_else(|| first.pointer("/payload/title"))
            .or_else(|| first.pointer("/title"))
            .and_then(|v| v.as_str())
            .map(|s| s.trim())
            .filter(|s| !s.is_empty())
            .map(|s| s.to_string());

        if title.is_none() {
            if let Some(indexed) = lookup_session_index_title(file_path, &native_session_id) {
                title = Some(indexed);
            }
        }

        let started_at = session_meta
            .and_then(|e| {
                e.pointer("/payload/timestamp")
                    .or_else(|| e.get("timestamp"))
                    .and_then(parse_timestamp)
            })
            .or_else(|| first.get("timestamp").and_then(parse_timestamp))
            .unwrap_or(0);

        let updated_at = entries
            .last()
            .and_then(|e| e.get("timestamp"))
            .and_then(parse_timestamp)
            .unwrap_or(started_at);

        let model = entries.iter().rev().find_map(|e| {
            e.pointer("/payload/model")
                .and_then(|v| v.as_str())
                .map(|s| s.to_string())
        });

        // Collect chat-facing message pairs (current + legacy formats) for the preview,
        // and derive the badge from the same traversal the viewer uses — otherwise the
        // list says 300 while the transcript renders 1956 rows.
        let chat_pairs = collect_chat_text_pairs(&entries);
        let message_count = saturating_count(collect_codex_messages(&entries).len());

        let first_user_raw = chat_pairs
            .iter()
            .find(|(role, text)| role == "user" && !looks_like_injected_context(text))
            .map(|(_, t)| t.clone())
            .or_else(|| {
                chat_pairs
                    .iter()
                    .find(|(role, _)| role == "user")
                    .map(|(_, t)| t.clone())
            });

        let recent_messages = recent_messages_from(chat_pairs);

        let project_path = session_meta
            .and_then(|e| e.pointer("/payload/cwd"))
            .or_else(|| first.pointer("/payload/cwd"))
            .or_else(|| first.pointer("/cwd"))
            .and_then(|v| v.as_str())
            .map(|s| s.to_string())
            .or_else(|| {
                // turn_context / workspace
                entries.iter().find_map(|e| {
                    e.pointer("/payload/cwd")
                        .and_then(|v| v.as_str())
                        .map(|s| s.to_string())
                })
            });

        Ok(ParsedMeta {
            native_session_id,
            title,
            first_user_message: first_user_raw,
            recent_messages,
            model,
            started_at,
            updated_at,
            message_count,
            project_path,
        })
    }

    fn parse_messages(&self, file_path: &Path) -> Result<Vec<ParsedMessage>> {
        let entries = read_jsonl(file_path)?;
        Ok(collect_codex_messages(&entries))
    }

    fn extract_session_id(&self, file_path: &Path) -> Option<String> {
        extract_codex_session_id_from_filename(file_path)
    }

    fn resume_command(&self, native_session_id: &str, _project_path: &str) -> Option<Vec<String>> {
        Some(vec!["resume".to_string(), native_session_id.to_string()])
    }

    /// 委派 `codex delete <uuid>`：codex 自己维护 `~/.codex/sessions/**` 与
    /// `session_index.jsonl`，绕过 CLI 直接删文件会留下陈旧索引（无报错）。
    fn delete_support(&self) -> SessionDeleteSupport {
        SessionDeleteSupport::Native
    }

    /// `codex delete --force <uuid>`。
    ///
    /// # `--force` 是必需的（2026-10-30 实测，由 CLI 自己指出）
    ///
    /// 无 `--force` 时 codex 拒绝在非交互环境删除：
    /// `cannot confirm session deletion without an interactive terminal;
    ///  rerun with --force and a session UUID` —— 我们是 headless 调用，
    /// 没有 TTY 可确认，所以必须显式 `--force`（确认由 Neeko 的对话框负责）。
    ///
    /// `--force` 同时要求 `SESSION` 必须是 **UUID**（`codex delete --help`：
    /// “Delete without prompting. SESSION must be a UUID”）—— 我们传的正是
    /// `native_session_id`（从 `rollout-<ts>-<uuid>.jsonl` 提取的 UUID），符合要求。
    fn delete_command(
        &self,
        native_session_id: &str,
        _project_path: Option<&str>,
        _file_path: &Path,
    ) -> Option<Vec<String>> {
        Some(vec![
            "codex".to_string(),
            "delete".to_string(),
            "--force".to_string(),
            native_session_id.to_string(),
        ])
    }
}

/// 从 Codex 文件名中提取 UUID
///
/// 文件名格式：`rollout-YYYY-MM-DDThh-mm-ss-<uuid>.jsonl`
fn extract_codex_session_id_from_filename(path: &Path) -> Option<String> {
    let file_name = path.file_name()?.to_str()?;
    // Match pattern: rollout-YYYY-MM-DDThh-mm-ss-<uuid>.jsonl
    // UUID is the last segment before .jsonl
    let re =
        Regex::new(r"^rollout-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-([a-f0-9-]+)\.jsonl$").ok()?;
    let caps = re.captures(file_name)?;
    Some(caps.get(1)?.as_str().to_string())
}
