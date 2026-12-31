//! `ReasonixAdapter` 与 `AgentSessionAdapter` 实现：会话元数据解析（`parse_meta`）、
//! 正文消息入口（`parse_messages`）、原生 `resume` / `delete` 命令拼装。

use std::path::{Path, PathBuf};

use anyhow::{bail, Context, Result};

use crate::common::agent::descriptor;
use crate::conversation::adapter::{
    AgentSessionAdapter, ParsedMessage, ParsedMeta, SessionDeleteSupport,
};
use crate::conversation::adapters::{parse_timestamp, saturating_count};
use crate::conversation::normalize::recent_messages_from;

use super::is_main_reasonix_session;
use super::messages::collect_reasonix_messages;
use super::paths::{events_path_for, meta_path_for, project_path_from_file};
use super::transcript::{content_as_text, extract_human_user_prompt, load_transcript_entries};

/// Reasonix CLI session adapter.
pub struct ReasonixAdapter;

impl AgentSessionAdapter for ReasonixAdapter {
    fn agent_id(&self) -> &str {
        "reasonix"
    }

    fn session_root(&self) -> PathBuf {
        // 路径事实的唯一来源：`common::agent::descriptor`（同一行里也声明着 hook 配置根，
        // 两处无法互相漂移）。
        descriptor::transcript_root(self.agent_id())
    }

    fn encode_style(&self) -> Option<crate::conversation::scope::EncodeStyle> {
        Some(crate::conversation::scope::EncodeStyle::Claude)
    }

    fn file_pattern(&self) -> &str {
        descriptor::file_pattern(self.agent_id())
    }

    #[allow(clippy::cast_possible_truncation)]
    fn parse_meta(&self, file_path: &Path) -> Result<ParsedMeta> {
        if !is_main_reasonix_session(file_path) {
            bail!("skip: Reasonix non-main session {}", file_path.display());
        }

        let stem = file_path
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("unknown")
            .to_string();

        let mut title: Option<String> = None;
        let mut started_at: i64 = 0;
        let mut updated_at: i64 = 0;
        let mut model: Option<String> = None;
        let mut message_count: u32 = 0;
        let mut native_session_id = stem.clone();

        let meta_file = meta_path_for(file_path);
        if meta_file.is_file() {
            let raw = std::fs::read_to_string(&meta_file).context("read jsonl.meta")?;
            if let Ok(m) = serde_json::from_str::<serde_json::Value>(&raw) {
                if let Some(id) = m.get("id").and_then(|v| v.as_str()) {
                    native_session_id = id.to_string();
                }
                started_at = m.get("created_at").and_then(parse_timestamp).unwrap_or(0);
                updated_at = m
                    .get("updated_at")
                    .and_then(parse_timestamp)
                    .unwrap_or(started_at);
                model = m
                    .get("model")
                    .and_then(|v| v.as_str())
                    .map(|s| s.to_string());
                title = m
                    .get("preview")
                    .and_then(|v| v.as_str())
                    .map(|s| s.trim().to_string())
                    .filter(|s| !s.is_empty());
                message_count = m.get("turns").and_then(|v| v.as_u64()).unwrap_or(0) as u32;
            }
        }

        // Prefer events-backed transcript when richer than the main stub jsonl.
        let entries = load_transcript_entries(file_path);
        // 徽标必须等于正文视图条数：用与 `parse_messages` 同一次遍历得出的条数，
        // 而不是 events 行数（后者会把空文本行、被过滤行也算进去）。
        let derived_count = saturating_count(collect_reasonix_messages(&entries).len());
        // meta.turns is often under-counted vs full event log — take the max.
        message_count = message_count.max(derived_count);

        let first_user_raw = entries
            .iter()
            .find(|e| e.get("role").and_then(|v| v.as_str()) == Some("user"))
            .map(|e| content_as_text(e.get("content").unwrap_or(&serde_json::Value::Null)))
            .filter(|s| !s.trim().is_empty())
            .map(|s| extract_human_user_prompt(&s));

        if title.is_none() {
            title = first_user_raw
                .as_ref()
                .map(|s| s.chars().take(80).collect());
        }

        if started_at == 0 {
            if let Ok(meta) = std::fs::metadata(file_path) {
                if let Ok(created) = meta.created() {
                    if let Ok(d) = created.duration_since(std::time::UNIX_EPOCH) {
                        started_at = d.as_millis() as i64;
                    }
                }
                if let Ok(modified) = meta.modified() {
                    if let Ok(d) = modified.duration_since(std::time::UNIX_EPOCH) {
                        updated_at = d.as_millis() as i64;
                    }
                }
            }
        }
        if updated_at == 0 {
            updated_at = started_at;
        }

        if model.is_none() {
            if let Some(pos) = stem.find("-deepseek") {
                model = Some(stem[pos + 1..].to_string());
            } else {
                let parts: Vec<&str> = stem.split('-').collect();
                if parts.len() >= 3 {
                    model = Some(parts[2..].join("-"));
                }
            }
        }

        // Preview: prefer human-facing user/assistant text (not tool-only rows)
        let mut recent_pairs: Vec<(String, String)> = Vec::new();
        if let Some(ref u) = first_user_raw {
            recent_pairs.push(("user".to_string(), u.clone()));
        }
        for e in &entries {
            let role = e.get("role").and_then(|v| v.as_str()).unwrap_or("");
            if role != "assistant" {
                continue;
            }
            let text = content_as_text(e.get("content").unwrap_or(&serde_json::Value::Null));
            let t = text.trim().to_string();
            if t.is_empty() {
                continue;
            }
            recent_pairs.push(("assistant".to_string(), t));
        }
        let recent_messages = recent_messages_from(recent_pairs);

        Ok(ParsedMeta {
            native_session_id,
            title,
            first_user_message: first_user_raw,
            recent_messages,
            model,
            started_at,
            updated_at,
            message_count,
            project_path: project_path_from_file(file_path),
        })
    }

    fn parse_messages(&self, file_path: &Path) -> Result<Vec<ParsedMessage>> {
        if !is_main_reasonix_session(file_path) {
            bail!("skip: Reasonix not a main session file");
        }
        Ok(collect_reasonix_messages(&load_transcript_entries(
            file_path,
        )))
    }

    fn extract_session_id(&self, file_path: &Path) -> Option<String> {
        let meta_file = meta_path_for(file_path);
        if meta_file.is_file() {
            if let Ok(raw) = std::fs::read_to_string(meta_file) {
                if let Ok(m) = serde_json::from_str::<serde_json::Value>(&raw) {
                    if let Some(id) = m.get("id").and_then(|v| v.as_str()) {
                        return Some(id.to_string());
                    }
                }
            }
        }
        file_path
            .file_stem()
            .and_then(|s| s.to_str())
            .map(|s| s.to_string())
    }

    fn resume_command(&self, native_session_id: &str, project_path: &str) -> Option<Vec<String>> {
        // pflag requires `--resume=<value>` (NoOptDefVal treats space-separated
        // `--resume value` as boolean true without consuming the next arg).
        if project_path.is_empty() {
            Some(vec![format!("--resume={}", native_session_id)])
        } else {
            Some(vec![
                "--dir".into(),
                project_path.to_string(),
                format!("--resume={}", native_session_id),
            ])
        }
    }

    fn resume_command_for_file(
        &self,
        native_session_id: &str,
        project_path: &str,
        file_path: &Path,
    ) -> Option<Vec<String>> {
        // Prefer absolute session file path for unique match (docs: id | path | title substring).
        // Fall back to native session id when path is empty/missing.
        let query = {
            let p = file_path.to_string_lossy();
            if !p.is_empty() && file_path.extension().and_then(|e| e.to_str()) == Some("jsonl") {
                p.to_string()
            } else if !native_session_id.is_empty() {
                native_session_id.to_string()
            } else {
                return None;
            }
        };

        // Interactive TUI resume — works in Neeko PTY (needs a real terminal).
        // Do NOT use `run --resume` here: that is one-shot task mode, not session continue.
        // pflag requires `--resume=<value>`; `--resume value` (space-separated)
        // is treated as boolean true via NoOptDefVal and the value is dropped.
        if project_path.is_empty() {
            Some(vec![format!("--resume={}", query)])
        } else {
            Some(vec![
                "--dir".into(),
                project_path.to_string(),
                format!("--resume={}", query),
            ])
        }
    }

    /// Reasonix 无官方删除命令 ⇒ 删主 jsonl 与其兄弟文件。
    fn delete_support(&self) -> SessionDeleteSupport {
        SessionDeleteSupport::Storage
    }

    /// 删除单元 = `<id>.jsonl` + `<id>.events.jsonl` + `<id>.jsonl.meta`。
    ///
    /// 三者都是这条会话独占、且**不共享**的存储（events 是多轮正文的唯一来源，
    /// meta 是 reasonix 的列表元数据；只删主文件会留下一个会“复活”的孤儿）。
    /// 缺失的兄弟文件由 manager 跳过（旧会话没有 events / meta 是常态）。
    fn delete_targets(&self, file_path: &Path, _native_session_id: &str) -> Vec<PathBuf> {
        vec![
            file_path.to_path_buf(),
            events_path_for(file_path),
            meta_path_for(file_path),
        ]
    }
}
