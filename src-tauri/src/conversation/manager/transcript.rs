//! 正文层：解析、单槽缓存、分页（红线 4 的字节预算）、统计、正文内搜索。
//!
//! 分页只是**传输**边界（解析仍完整），所以搜索 / 统计 / 导出继续走全量
//! [`ConversationManager::get_messages`]。

use anyhow::{Context, Result};
use chrono::DateTime;

use crate::conversation::adapter::ParsedMessage;
use crate::conversation::adapters::saturating_count;
use crate::conversation::types::{
    ConversationMessage, ConversationMessagePage, ConversationSearchHit, ConversationStats,
    ToolCallRef,
};

use super::core::{parse_conversation_id, CachedTranscript, ConversationManager};

/// 单页正文的序列化字节预算（红线 4 的 2MB 上限留出外层包装与前端解析余量）。
pub(super) const MESSAGE_PAGE_BYTE_BUDGET: usize = 1_500_000;

/// 单页条数上限：避免「极小消息」把单页条数拉爆（也限制前端单次渲染批次）。
pub(super) const MESSAGE_PAGE_MAX_ITEMS: usize = 800;

/// 工具调用清单上限：清单随会话线性增长（每条约 60 字节），超出即截断；
/// `tool_calls` 仍是真实总数，`tool_call_list_truncated` 告知前端（红线 4 的同一约束）。
pub(super) const MAX_TOOL_CALL_REFS: usize = 2000;

impl ConversationManager {
    /// 获取一页会话正文（红线 4：单次 IPC 载荷受预算约束）。
    ///
    /// 分页只是**传输**边界：解析仍然完整（本地文件，不涉 IPC），因此搜索/统计/导出
    /// 这些需要全量的路径继续用 [`Self::get_messages`]。
    pub fn get_messages_page(
        &self,
        conversation_id: &str,
        offset: u32,
    ) -> Result<ConversationMessagePage> {
        let all = self.load_transcript(conversation_id)?;
        let start = (offset as usize).min(all.len());
        let end = page_end(&all, start);
        Ok(build_message_page(&all, start, end, end < all.len()))
    }

    /// 取「以尾部为锚」的一页正文：`offset_from_end` 表示跳过末尾多少条。
    ///
    /// 正文视图从最新消息开始看，所以首屏要的是尾页；`offset_from_end = 0` 即最后一页。
    /// `has_more` 的语义随之变成「更早的方向还有」。
    pub fn get_messages_page_from_end(
        &self,
        conversation_id: &str,
        offset_from_end: u32,
    ) -> Result<ConversationMessagePage> {
        let all = self.load_transcript(conversation_id)?;
        let end = all.len().saturating_sub(offset_from_end as usize);
        let start = page_start_from_end(&all, end);
        Ok(build_message_page(&all, start, end, start > 0))
    }

    /// 正文统计（工具调用清单 / thinking 计数）。由 Rust 计算，避免前端为计数持有全量正文。
    pub fn conversation_stats(&self, conversation_id: &str) -> Result<ConversationStats> {
        let all = self.load_transcript(conversation_id)?;
        Ok(summarize_transcript(&all))
    }

    /// 正文内搜索：返回命中定位 + 片段（不返回正文，载荷与命中数成正比）。
    pub fn search_messages(
        &self,
        conversation_id: &str,
        query: &str,
    ) -> Result<Vec<ConversationSearchHit>> {
        /// 单次搜索最多返回的命中数（超出即截断，前端提示可继续输入缩小范围）。
        const MAX_HITS: usize = 200;
        /// 命中片段前后保留的字符数。
        const SNIPPET_RADIUS: usize = 40;

        let trimmed = query.trim();
        if trimmed.is_empty() {
            return Ok(Vec::new());
        }
        // 大小写不敏感匹配必须直接在**原串**上做：`to_lowercase()` 可能改变字节长度（如 `İ`），
        // 用它算出的偏移会让片段错位甚至切坏多字节字符。
        let pattern = regex::RegexBuilder::new(&regex::escape(trimmed))
            .case_insensitive(true)
            .build()
            .context("invalid search pattern")?;
        let all = self.load_transcript(conversation_id)?;

        let mut hits: Vec<ConversationSearchHit> = Vec::new();
        for message in all.iter() {
            if hits.len() >= MAX_HITS {
                break;
            }
            if let Some(matched) = pattern.find(&message.content) {
                hits.push(ConversationSearchHit {
                    seq: message.seq,
                    role: message.role.clone(),
                    snippet: snippet_around(
                        &message.content,
                        matched.start(),
                        matched.end() - matched.start(),
                        SNIPPET_RADIUS,
                    ),
                });
            }
        }
        Ok(hits)
    }

    /// 取（缓存的）完整正文。分页是传输边界，解析只做一次。
    fn load_transcript(
        &self,
        conversation_id: &str,
    ) -> Result<std::sync::Arc<Vec<ConversationMessage>>> {
        let file_path = self.session_file_path(conversation_id)?;
        let (file_len, file_modified) = transcript_stamp(&file_path);

        {
            let cache = self
                .transcript
                .lock()
                .map_err(|e| anyhow::anyhow!("Transcript cache lock poisoned: {e}"))?;
            if let Some(hit) = cache.as_ref() {
                if hit.conversation_id == conversation_id
                    && hit.file_len == file_len
                    && hit.file_modified == file_modified
                {
                    return Ok(std::sync::Arc::clone(&hit.messages));
                }
            }
        }

        let messages = std::sync::Arc::new(self.get_messages(conversation_id)?);
        let mut cache = self
            .transcript
            .lock()
            .map_err(|e| anyhow::anyhow!("Transcript cache lock poisoned: {e}"))?;
        *cache = Some(CachedTranscript {
            conversation_id: conversation_id.to_string(),
            file_len,
            file_modified,
            messages: std::sync::Arc::clone(&messages),
        });
        Ok(messages)
    }

    /// 会话正文对应的原生文件路径（缓存未命中时的解析入口）。
    fn session_file_path(&self, conversation_id: &str) -> Result<std::path::PathBuf> {
        let cache = self.lock_cache()?;
        cache
            .get(conversation_id)
            .map(|m| m.file_path.clone())
            .context("Conversation not found in cache")
    }

    /// 获取会话的完整消息列表
    pub fn get_messages(&self, conversation_id: &str) -> Result<Vec<ConversationMessage>> {
        let (agent_id, _native_id) =
            parse_conversation_id(conversation_id).context("Invalid conversation ID format")?;

        let adapter = self
            .adapters
            .get(agent_id)
            .with_context(|| format!("Adapter not found for agent: {agent_id}"))?;

        let file_path = {
            let cache = self.lock_cache()?;
            cache
                .get(conversation_id)
                .map(|m| m.file_path.clone())
                .context("Conversation not found in cache")?
        };

        let parsed: Vec<ParsedMessage> = adapter.parse_messages(&file_path)?;
        Ok(parsed
            .into_iter()
            .map(|p| ConversationMessage {
                role: p.role,
                content: p.content,
                blocks: p.blocks,
                model: p.model,
                timestamp: p.timestamp,
                seq: p.seq,
            })
            .collect())
    }

    /// 丢掉单槽正文缓存里属于 `conversation_id` 的那份（删后不应再命中）。
    pub(super) fn drop_transcript_cache(&self, conversation_id: &str) {
        if let Ok(mut slot) = self.transcript.lock() {
            let matches = slot
                .as_ref()
                .is_some_and(|cached| cached.conversation_id == conversation_id);
            if matches {
                *slot = None;
            }
        }
    }
}

/// 单页正文的装配（头分页 / 尾分页共用）。
fn build_message_page(
    all: &[ConversationMessage],
    start: usize,
    end: usize,
    has_more: bool,
) -> ConversationMessagePage {
    ConversationMessagePage {
        items: all[start..end].to_vec(),
        total: saturating_count(all.len()),
        offset: saturating_count(start),
        limit: saturating_count(end - start),
        has_more,
    }
}

/// 正文统计（纯函数，便于直测）：工具调用 / thinking 计数 + 侧边栏清单。
pub(super) fn summarize_transcript(messages: &[ConversationMessage]) -> ConversationStats {
    use crate::conversation::types::MessageBlock;

    let mut tool_call_list: Vec<ToolCallRef> = Vec::new();
    let mut tool_calls: u32 = 0;
    let mut thinking_count: u32 = 0;
    let mut unique_tools: Vec<String> = Vec::new();

    for message in messages {
        for (block_idx, block) in message.blocks.iter().enumerate() {
            match block {
                MessageBlock::ToolUse { name, input, .. } => {
                    tool_calls += 1;
                    if !unique_tools.iter().any(|known| known == name) {
                        unique_tools.push(name.clone());
                    }
                    if tool_call_list.len() < MAX_TOOL_CALL_REFS {
                        tool_call_list.push(ToolCallRef {
                            seq: message.seq,
                            block_idx: saturating_count(block_idx),
                            name: name.clone(),
                            summary: tool_call_summary(name, input),
                        });
                    }
                }
                MessageBlock::Thinking { .. } => thinking_count += 1,
                _ => {}
            }
        }
    }

    ConversationStats {
        total_messages: saturating_count(messages.len()),
        tool_calls,
        thinking_count,
        unique_tools,
        tool_call_list_truncated: tool_calls > saturating_count(tool_call_list.len()),
        tool_call_list,
    }
}

/// 计算「以 `end` 为右端」的一页起点：与 [`page_end`] 同构，方向相反，
/// 同样保证至少 1 条（超大单条消息不会让 offset 卡死）。
pub(super) fn page_start_from_end(messages: &[ConversationMessage], end: usize) -> usize {
    let end = end.min(messages.len());
    let mut bytes = 0usize;
    let mut start = end;
    while start > 0 {
        let index = start - 1;
        if end - start >= MESSAGE_PAGE_MAX_ITEMS || bytes >= MESSAGE_PAGE_BYTE_BUDGET {
            break;
        }
        bytes += serde_json::to_vec(&messages[index]).map_or(0, |v| v.len());
        start = index;
    }
    start
}

/// 工具调用摘要：路径 / 命令 / pattern 优先，其余截断序列化（与前端
/// `getToolSummary` 同一规则，两侧各自有测试；侧边栏用这份，块内渲染用前端那份）。
pub(super) fn tool_call_summary(name: &str, input: &serde_json::Value) -> String {
    /// 摘要字符上限。
    const SUMMARY_MAX_CHARS: usize = 120;

    let pick = |keys: &[&str]| -> Option<String> {
        keys.iter()
            .find_map(|key| input.get(*key).and_then(|v| v.as_str()))
            .map(|s| s.trim().to_string())
    };
    let picked = match name {
        "Read" | "Write" | "Edit" | "LS" | "Cat" => pick(&["file_path", "path"]),
        "Bash" => pick(&["command"]),
        "Grep" | "Glob" | "GlobSearch" => pick(&["pattern"]),
        _ => None,
    };
    let raw = picked.unwrap_or_else(|| {
        serde_json::to_string(input)
            .unwrap_or_default()
            .chars()
            .take(60)
            .collect()
    });
    crate::conversation::text::truncate(&raw, SUMMARY_MAX_CHARS)
}

/// 命中片段：围绕命中位置取前后若干字符，折叠换行（供搜索列表展示）。
fn snippet_around(content: &str, byte_idx: usize, needle_len: usize, radius: usize) -> String {
    let chars_before: String = {
        let prefix = content.get(..byte_idx).unwrap_or_default();
        let mut chars: Vec<char> = prefix.chars().collect();
        let skip = chars.len().saturating_sub(radius);
        chars.drain(..skip);
        chars.into_iter().collect()
    };
    let tail_start = content
        .get(byte_idx + needle_len..)
        .map(|rest| rest.chars().take(radius).collect::<String>())
        .unwrap_or_default();
    let needle = content
        .get(byte_idx..byte_idx + needle_len)
        .unwrap_or_default();
    let snippet = format!("{chars_before}{needle}{tail_start}");
    snippet.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// 会话文件指纹（长度 + 修改时间）。会话文件 append-only，靠这两项即可判定缓存失效。
fn transcript_stamp(path: &std::path::Path) -> (u64, Option<std::time::SystemTime>) {
    match std::fs::metadata(path) {
        Ok(meta) => (meta.len(), meta.modified().ok()),
        // 文件不可读时给一个必然不匹配的指纹：让缓存失效，由解析路径报出真实错误
        Err(_) => (u64::MAX, None),
    }
}

/// 计算本页结束下标（`start..end` 即本页切片）。
///
/// 约束：条数 ≤ [`MESSAGE_PAGE_MAX_ITEMS`]、累计序列化字节 ≤ [`MESSAGE_PAGE_BYTE_BUDGET`]，
/// 且**至少 1 条** —— 否则超大单条消息会让 offset 永不前进，前端死循环。
pub(super) fn page_end(messages: &[ConversationMessage], start: usize) -> usize {
    let start = start.min(messages.len());
    let mut bytes = 0usize;
    for (i, message) in messages[start..].iter().enumerate() {
        if i >= MESSAGE_PAGE_MAX_ITEMS || bytes >= MESSAGE_PAGE_BYTE_BUDGET {
            return start + i;
        }
        bytes += serde_json::to_vec(message).map_or(0, |v| v.len());
    }
    messages.len()
}

/// Format a Unix timestamp (ms or seconds) into a human-readable string.
pub(super) fn format_timestamp(ts: i64) -> String {
    let secs = if ts > 1_000_000_000_000 {
        ts / 1000
    } else {
        ts
    };
    match DateTime::from_timestamp(secs, 0) {
        Some(dt) => dt.format("%Y-%m-%d %H:%M:%S").to_string(),
        None => "Unknown".to_string(),
    }
}
