//! 元数据层查询：列表 / 分页 / 搜索 / 标题与标签更新。
//!
//! 全部落在 [`super::core`] 的 `cache` 上，不解析正文 —— 正文在 [`super::transcript`]。

use anyhow::{Context, Result};

use crate::common::git::ProjectScope;
use crate::conversation::types::{ConversationListPage, ConversationMeta};

use super::core::{
    meta_effective_title, meta_effective_title_with_source, title_change, ConversationManager,
    ListScope,
};

impl ConversationManager {
    /// 列出缓存的会话（全量，兼容旧调用方 / 测试）。
    ///
    /// - `scope`: 范围（见 [`ListScope`]）；项目级收**已解析的** [`ProjectScope`]
    /// - `agent_id`: 按 agent 过滤（为 None 时不过滤）
    /// - 结果按 `updated_at` 倒序排列
    pub fn list(
        &self,
        scope: ListScope<'_>,
        agent_id: Option<&str>,
    ) -> Result<Vec<ConversationMeta>> {
        let page = self.list_page(scope, agent_id, 0, 0)?;
        Ok(page.items)
    }

    /// Paginated list for fishbone / infinite scroll.
    ///
    /// - `limit == 0` means "return all remaining from offset".
    /// - `scope`: **范围是单值**（见 [`ListScope`]）。三个分支互斥，没有「谁优先」——
    ///   两维并存正是「调用方传了地址却按项目过滤」那类缺陷的入口。
    pub fn list_page(
        &self,
        scope: ListScope<'_>,
        agent_id: Option<&str>,
        offset: u32,
        limit: u32,
    ) -> Result<ConversationListPage> {
        let cache = self.lock_cache()?;

        let mut results: Vec<ConversationMeta> = cache
            .values()
            .filter(|m| {
                let matches_project = match &scope {
                    ListScope::Unit(unit) => unit.owns(m.project_path.as_deref()),
                    ListScope::Project(project) => project.owns(m.project_path.as_deref()),
                    ListScope::All => true,
                };
                let matches_agent = match agent_id {
                    Some(aid) => m.agent_id == aid,
                    None => true,
                };
                matches_project && matches_agent
            })
            .cloned()
            .collect();

        results.sort_by_key(|b| std::cmp::Reverse(b.updated_at));

        let total = u32::try_from(results.len()).unwrap_or(u32::MAX);
        let start = (offset as usize).min(results.len());
        let end = if limit == 0 {
            results.len()
        } else {
            (start + limit as usize).min(results.len())
        };
        let items: Vec<ConversationMeta> = results[start..end].to_vec();
        let has_more = (u64::from(offset) + items.len() as u64) < u64::from(total);

        Ok(ConversationListPage {
            items,
            total,
            offset,
            limit,
            has_more,
        })
    }

    /// 搜索会话
    ///
    /// - `query`: 搜索关键词，为空时返回空列表
    /// - `project`: 按**项目身份**过滤（`None` = 全量）
    /// - 匹配字段：title（含 user_title）和 preview
    pub fn search(
        &self,
        query: &str,
        project: Option<&ProjectScope>,
    ) -> Result<Vec<ConversationMeta>> {
        if query.is_empty() {
            return Ok(Vec::new());
        }

        let cache = self.lock_cache()?;

        let query_lower = query.to_lowercase();
        let mut results: Vec<ConversationMeta> = cache
            .values()
            .filter(|m| {
                // 项目归属：History 是项目级的（会话落在该项目任一注册根下即属于它）。
                if let Some(project) = project {
                    if !project.owns(m.project_path.as_deref()) {
                        return false;
                    }
                }
                // 模糊匹配：title（含 user_title）和 preview
                let title = m.user_title.as_deref().unwrap_or(&m.title);
                title.to_lowercase().contains(&query_lower)
                    || m.preview.to_lowercase().contains(&query_lower)
            })
            .cloned()
            .collect();

        results.sort_by_key(|b| std::cmp::Reverse(b.updated_at));
        Ok(results)
    }

    /// 更新会话元数据（仅内存）
    pub fn update_meta(
        &self,
        id: &str,
        user_title: Option<String>,
        tags: Option<Vec<String>>,
    ) -> Result<()> {
        let pending = {
            let mut cache = self.lock_cache()?;
            let meta = cache.get_mut(id).context("Conversation not found")?;
            let old_title = meta_effective_title(meta);
            if let Some(title) = user_title {
                meta.user_title = Some(title);
            }
            if let Some(t) = tags {
                meta.tags = t;
            }
            title_change(
                old_title.as_deref(),
                &meta.agent_id,
                &meta.native_session_id,
                meta_effective_title_with_source(meta),
            )
        };
        self.notify_title_observer(pending);
        Ok(())
    }
}
