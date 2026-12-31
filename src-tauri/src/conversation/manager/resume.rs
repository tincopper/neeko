//! 恢复与导出：原生恢复命令、恢复上下文、Markdown 导出。

use anyhow::{Context, Result};

use crate::conversation::types::ConversationMessage;

use super::core::{non_empty_trimmed, parse_conversation_id, ConversationManager};
use super::transcript::format_timestamp;

impl ConversationManager {
    /// 获取会话的原生恢复命令
    ///
    /// 调用对应 adapter 的 resume_command。仅当 adapter 支持原生恢复时返回 Some。
    pub fn get_resume_command(&self, conversation_id: &str) -> Result<Option<Vec<String>>> {
        let (agent_id, _native_id) =
            parse_conversation_id(conversation_id).context("Invalid conversation ID format")?;

        let adapter = self
            .adapters
            .get(agent_id)
            .with_context(|| format!("Adapter not found for agent: {agent_id}"))?;

        let (native_session_id, project_path, file_path) = {
            let cache = self.lock_cache()?;
            let meta = cache
                .get(conversation_id)
                .context("Conversation not found in cache")?;
            (
                meta.native_session_id.clone(),
                meta.project_path.clone(),
                meta.file_path.clone(),
            )
        };

        // Prefer path-aware resume (e.g. Reasonix needs absolute session file path).
        Ok(adapter.resume_command_for_file(
            &native_session_id,
            project_path.as_deref().unwrap_or(""),
            &file_path,
        ))
    }

    /// 按 **agent + 原生会话 id** 直接取恢复命令，不经过 conversation 缓存。
    ///
    /// `get_resume_command` 走缓存是为了拿 `file_path`（少数 adapter 需要绝对路径）。
    /// 但**实时会话**（live-sessions 注册表里的那条）手里只有 agent 与 native id ——
    /// 要求用户先打开过 Histor 才能恢复，就是一个死入口。
    ///
    /// 代价：需要 `file_path` 的 adapter（如 Reasonix）在这里拿不到路径，返回 `None`
    /// （`resume_command` 的默认实现即如此）—— 表现为「这条会话不支持一键恢复」，
    /// 比静默失败好。
    #[must_use]
    pub fn resume_command_for_native(
        &self,
        agent_id: &str,
        native_session_id: &str,
        project_path: &str,
    ) -> Option<Vec<String>> {
        let adapter = self.adapters.get(agent_id)?;
        adapter.resume_command(native_session_id, project_path)
    }

    /// 按 **agent + 原生会话 id** 读缓存里的会话标题（用户改名优先）。
    ///
    /// 供 live-sessions 的 hook 投影回落：CLI hook 没带 `topic` 时，provider 已经在
    /// transcript 里写好的标题仍是权威会话事实。**纯内存**：只读 [`Self::cache`]，
    /// 不触发 `scan_*`、不读磁盘 —— hook 线程会调用它（红线 3），缓存刷新由既有
    /// conversation scan 链路负责。
    ///
    /// 标题优先级 `user_title` > `title`；trim 后为空 ⇒ `None`（不把空白串当名字）。
    /// `agent_id` / `native_session_id` 缺省同样直接返回 `None`（缺一就无法定址）。
    pub fn cached_title_for_native(
        &self,
        agent_id: &str,
        native_session_id: &str,
    ) -> Result<Option<String>> {
        if agent_id.trim().is_empty() || native_session_id.trim().is_empty() {
            return Ok(None);
        }
        let key = format!("{agent_id}:{native_session_id}");
        let cache = self.lock_cache()?;
        Ok(cache.get(&key).and_then(|meta| {
            meta.user_title
                .as_deref()
                .and_then(non_empty_trimmed)
                .or_else(|| non_empty_trimmed(&meta.title))
                .map(str::to_string)
        }))
    }

    /// 构建恢复上下文字符串
    ///
    /// 从最近 max_messages 条消息构建，用于不支持原生恢复的 Agent 的兜底方案。
    pub fn build_resume_context(&self, conversation_id: &str, max_messages: u32) -> Result<String> {
        let messages = self.get_messages(conversation_id)?;
        // 取最后 max_messages 条消息（按 seq 正序排列）
        let window: Vec<&ConversationMessage> = messages
            .iter()
            .rev()
            .take(max_messages as usize)
            .collect::<Vec<_>>();
        let window: Vec<&ConversationMessage> = window.into_iter().rev().collect();

        let mut context = String::from(
            "Below is the previous conversation. \
             Please continue based on this context:\n\n---\n",
        );
        for msg in &window {
            let role_upper = msg.role.to_uppercase();
            context.push_str(&format!("[{}]: {}\n", role_upper, msg.content));
        }
        context.push_str("---\n\nContinue:");
        Ok(context)
    }

    /// 导出会话为 Markdown 格式
    pub fn export_markdown(&self, conversation_id: &str) -> Result<String> {
        let meta = {
            let cache = self.lock_cache()?;
            cache
                .get(conversation_id)
                .cloned()
                .context("Conversation not found")?
        };
        let messages = self.get_messages(conversation_id)?;

        let title = meta.user_title.as_deref().unwrap_or(&meta.title);
        let mut md = format!("# {}\n\n", title);
        md.push_str(&format!("- **Agent**: {}\n", meta.agent_id));
        md.push_str(&format!(
            "- **Started**: {}\n",
            format_timestamp(meta.started_at)
        ));
        md.push_str(&format!(
            "- **Messages**: {}\n\n---\n\n",
            meta.message_count
        ));

        for msg in &messages {
            let timestamp = format_timestamp(msg.timestamp);
            md.push_str(&format!("### {} ({})\n\n", msg.role, timestamp));
            md.push_str(&format!("{}\n\n", msg.content));
        }

        Ok(md)
    }
}
