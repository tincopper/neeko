//! `ConversationManager`：类型、内部状态、缓存/标题通知管线与标题推导。
//!
//! 本模块拥有 `ConversationManager` 的字段与全部「锁内装配」原语；扫描编排在 [`super::scan`]、
//! glob 匹配在 [`super::glob`]、列表/搜索在 [`super::listing`]、正文分页在
//! [`super::transcript`]、恢复与导出在 [`super::resume`]、删除在 [`super::delete`]。
//! 兄弟模块经 `pub(super)` 访问这里的状态 —— 状态只有一个家。

use std::collections::hash_map::Entry;
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex, MutexGuard};

use anyhow::Result;

use crate::common::agent::title::{
    admit_candidates_with_source, placeholder_label, TitleCandidate, TitleSource,
};
use crate::common::git::{ProjectScope, UnitScope};
use crate::conversation::adapter::AgentSessionAdapter;
use crate::conversation::types::{ConversationMessage, ConversationMeta};

/// 会话列表的**范围**（已解析形态）。
///
/// 一个概念三个值，而不是两个可空参数：`project` 与 `unit` 并存时必然要定「谁优先」，
/// 那条隐式优先级就是「传了地址却按项目根过滤」的入口。命令层负责把 wire 形态
/// （[`crate::conversation::types::ConversationListScope`]）解析成本枚举。
///
/// 项目级收的是**已解析的范围对象**而不是一个路径字符串：项目 = 主 checkout + 全部 linked
/// worktree（[`ProjectScope`]），一个字符串表达不了它（红线 12：不为路径→项目身份再造一套
/// 前缀规则）。
#[derive(Debug, Clone, Copy)]
pub enum ListScope<'a> {
    /// 不过滤（全量）。仅内部诊断 / 测试使用 —— 命令层要求调用方显式给出范围。
    All,
    /// 项目级（History 面板）：会话 cwd 落在该项目的**任一**注册根下。
    Project(&'a ProjectScope),
    /// 单元级（agent-chat 恢复列表）：会话归属该 Workspace 单元（最深根胜出）。
    Unit(&'a UnitScope),
}

/// 扫描进度事件里的 `project_path`：**显示用**的代表根（wire 字段名不变）。
///
/// 真正的范围是根**集合**（主 checkout + 全部 linked worktree）；事件载荷只能放一个字符串，
/// 取第一个（项目根）。它不是任何判据 —— 只是「正在扫哪个项目」的提示。
pub(super) fn progress_project_path(project_roots: Option<&[PathBuf]>) -> Option<String> {
    project_roots
        .and_then(|roots| roots.first())
        .map(|root| root.to_string_lossy().to_string())
}

/// 会话标题解析（供 `scan` 循环与单测复用）。
///
/// 阶梯（候选顺序即质量序，`ParsedMeta::title_candidates` 负责给出）：
/// CLI 自述（`aiTitle` / `session_title` / hook topic）→ 首条用户意图行 → 兜底串。
///
/// **判决统一走 `title::admit`**（`admit_candidates`），与实时侧栏同一份判据。
/// 历史列表曾用 `normalize_session_text` 自己挑，与侧栏的两套判据长期分叉 ——
/// 同一台机器上侧栏拒绝 `claude` 当标题，历史列表却把两条会话显示成 `claude`。
///
/// 兜底串 `<agent_id> <native_session_id 前 8 位>` 是**最后手段**：它保证
/// `ConversationMeta.title` 非空（wire 契约），不参与「配不配当标题」的判定。
#[cfg(test)]
pub(crate) fn resolve_title(
    candidates: &[TitleCandidate<'_>],
    agent_id: &str,
    native_session_id: &str,
) -> String {
    resolve_title_with_source(candidates, agent_id, native_session_id).0
}

/// 会话标题变化观察者：`(agent_id, native_session_id, title, source)`。
///
/// 在 `ConversationManager` 缓存锁之外调用；未注册时所有读取/扫描行为不变。
pub type ConversationTitleObserver = Arc<dyn Fn(&str, &str, &str, TitleSource) + Send + Sync>;

/// 一次待投递的标题观察（锁内构造值，锁外发送）。
pub(super) struct TitleObservation {
    pub(super) agent_id: String,
    pub(super) native_session_id: String,
    pub(super) title: String,
    pub(super) source: TitleSource,
}

/// 内存缓存 + 扫描编排
///
/// 职责：
/// - 持有所有 AgentSessionAdapter 实例
/// - 扫描 Agent 原生会话文件，提取元数据存入内存缓存
/// - 提供查询、搜索、消息查看、恢复上下文构建、Markdown 导出等功能
#[allow(clippy::type_complexity)]
pub struct ConversationManager {
    pub(super) adapters: HashMap<String, Box<dyn AgentSessionAdapter>>,
    pub(super) cache: Mutex<HashMap<String, ConversationMeta>>,
    /// Whether the cold-start disk index has been applied this process.
    pub(super) disk_index_hydrated: Mutex<bool>,
    /// Optional progress callback for scan_agents (command layer may emit Tauri events).
    pub(super) scan_progress: Mutex<Option<Box<dyn Fn(ScanProgressEvent) + Send>>>,
    /// 单槽正文缓存：分页只解析一次（见 `load_transcript`）。
    pub(super) transcript: Mutex<Option<CachedTranscript>>,
    /// 标题变化观察者（组合根注入；通知在缓存锁外发出）。
    pub(super) title_observer: Mutex<Option<ConversationTitleObserver>>,
}

/// 最近一次正文解析结果。用于分页：否则每一页都会重新解析整份会话文件
/// （实测最大会话 4293 条：7 页 = 7 次全量解析 ≈ 3.7s，而单次解析 ≈ 0.5s）。
///
/// 只缓存**一个**会话、且以 (文件长度, 修改时间) 失效 —— 它是读放大缓存，不是持久化
/// （会话文件是 append-only，变长即失效，不会读到旧正文）。
pub(super) struct CachedTranscript {
    pub(super) conversation_id: String,
    pub(super) file_len: u64,
    pub(super) file_modified: Option<std::time::SystemTime>,
    pub(super) messages: std::sync::Arc<Vec<ConversationMessage>>,
}

/// Lightweight progress signal emitted during multi-agent scan.
#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScanProgressEvent {
    /// Agent currently being scanned.
    pub agent_id: String,
    /// `start` | `done` | `error`
    pub phase: String,
    /// Sessions found for this agent after `done` (0 on start/error).
    pub sessions_found: u32,
    /// **显示用**的代表根（项目根）；`None` = 全量扫描。
    ///
    /// wire 字段名保持 `projectPath`（前端已按它渲染进度）：真正的范围是根**集合**
    /// （主 checkout + 全部 linked worktree），见 [`progress_project_path`]。
    pub project_path: Option<String>,
}

impl ConversationManager {
    /// 创建 ConversationManager，注入适配器列表
    #[must_use]
    pub fn new(adapters: Vec<Box<dyn AgentSessionAdapter>>) -> Self {
        let mut adapter_map = HashMap::new();
        for adapter in adapters {
            adapter_map.insert(adapter.agent_id().to_string(), adapter);
        }
        Self {
            adapters: adapter_map,
            cache: Mutex::new(HashMap::new()),
            disk_index_hydrated: Mutex::new(false),
            scan_progress: Mutex::new(None),
            transcript: Mutex::new(None),
            title_observer: Mutex::new(None),
        }
    }

    /// Register a process-wide scan progress listener (overwrites previous).
    pub fn set_scan_progress_handler(
        &self,
        handler: Option<Box<dyn Fn(ScanProgressEvent) + Send>>,
    ) {
        if let Ok(mut slot) = self.scan_progress.lock() {
            *slot = handler;
        }
    }

    /// 注册标题变化观察者（`None` = 取消）。
    pub fn set_title_observer(&self, observer: Option<ConversationTitleObserver>) {
        if let Ok(mut slot) = self.title_observer.lock() {
            *slot = observer;
        }
    }

    pub(super) fn lock_cache(&self) -> Result<MutexGuard<'_, HashMap<String, ConversationMeta>>> {
        self.cache
            .lock()
            .map_err(|e| anyhow::anyhow!("Cache lock poisoned: {e}"))
    }

    fn mark_disk_index_hydrated(&self) {
        if let Ok(mut flag) = self.disk_index_hydrated.lock() {
            *flag = true;
        }
    }

    pub(super) fn notify_title_observer(
        &self,
        pending: impl IntoIterator<Item = TitleObservation>,
    ) {
        let observer = self
            .title_observer
            .lock()
            .ok()
            .and_then(|slot| slot.clone());
        if let Some(observer) = observer {
            for item in pending {
                observer(
                    &item.agent_id,
                    &item.native_session_id,
                    &item.title,
                    item.source,
                );
            }
        }
    }

    pub(super) fn store_scanned_conversation(
        &self,
        mut conversation: ConversationMeta,
        admitted_source: Option<TitleSource>,
    ) -> Result<()> {
        let pending = {
            let mut cache = self.lock_cache()?;
            let previous = cache.get(&conversation.id);
            let old_title = previous.and_then(meta_effective_title);
            if let Some(prev) = previous {
                conversation.user_title = prev.user_title.clone();
                conversation.tags = prev.tags.clone();
            }
            let next = user_title_with_source(&conversation)
                .or_else(|| admitted_source.map(|source| (conversation.title.clone(), source)));
            let pending = title_change(
                old_title.as_deref(),
                &conversation.agent_id,
                &conversation.native_session_id,
                next,
            );
            cache.insert(conversation.id.clone(), conversation);
            pending
        };
        self.notify_title_observer(pending);
        Ok(())
    }

    pub(super) fn emit_progress(&self, event: ScanProgressEvent) {
        if let Ok(slot) = self.scan_progress.lock() {
            if let Some(handler) = slot.as_ref() {
                handler(event);
            }
        }
    }

    /// Hydrate memory cache from `~/.neeko/conversation-index.json` once when empty.
    ///
    /// Safe to call on every list/search: no-ops after first successful attempt
    /// (including missing file). Does not overwrite non-empty cache entries.
    pub fn hydrate_from_disk_index_if_empty(&self) -> Result<bool> {
        {
            let hydrated = self
                .disk_index_hydrated
                .lock()
                .map_err(|e| anyhow::anyhow!("disk_index_hydrated lock poisoned: {e}"))?;
            if *hydrated {
                return Ok(false);
            }
        }

        if !self.lock_cache()?.is_empty() {
            self.mark_disk_index_hydrated();
            return Ok(false);
        }

        let index = match crate::conversation::disk_index::load_default_index() {
            Ok(Some(index)) => index,
            outcome => {
                if let Err(e) = outcome {
                    log::warn!("conversation disk index load failed: {e:#}");
                }
                self.mark_disk_index_hydrated();
                return Ok(false);
            }
        };

        let pending = {
            let mut cache = self.lock_cache()?;
            if cache.is_empty() {
                let mut pending = Vec::new();
                for meta in index.conversations {
                    if let Entry::Vacant(slot) = cache.entry(meta.id.clone()) {
                        if let Some(item) = title_change(
                            None,
                            &meta.agent_id,
                            &meta.native_session_id,
                            meta_effective_title_with_source(&meta),
                        ) {
                            pending.push(item);
                        }
                        slot.insert(meta);
                    }
                }
                Some(pending)
            } else {
                None
            }
        };
        self.mark_disk_index_hydrated();
        let Some(pending) = pending else {
            return Ok(false);
        };
        self.notify_title_observer(pending);
        Ok(true)
    }

    /// Persist current memory cache to the cold-start disk index.
    pub fn persist_disk_index(&self) -> Result<()> {
        let snapshot: Vec<ConversationMeta> = {
            let cache = self.lock_cache()?;
            cache.values().cloned().collect()
        };
        crate::conversation::disk_index::save_default_index(snapshot)
    }
}

pub(super) fn non_empty_trimmed(value: &str) -> Option<&str> {
    let trimmed = value.trim();
    (!trimmed.is_empty()).then_some(trimmed)
}

fn user_title_with_source(meta: &ConversationMeta) -> Option<(String, TitleSource)> {
    let title = meta.user_title.as_deref().and_then(non_empty_trimmed)?;
    Some((title.to_string(), TitleSource::User))
}

pub(super) fn meta_effective_title(meta: &ConversationMeta) -> Option<String> {
    meta_effective_title_with_source(meta).map(|(title, _)| title)
}

pub(super) fn meta_effective_title_with_source(
    meta: &ConversationMeta,
) -> Option<(String, TitleSource)> {
    if let Some(user) = user_title_with_source(meta) {
        return Some(user);
    }
    let title = non_empty_trimmed(&meta.title)?;
    let placeholder = placeholder_label(Some(&meta.agent_id), "", &meta.native_session_id);
    (title != placeholder).then(|| (title.to_string(), TitleSource::Native))
}

pub(super) fn title_change(
    old_title: Option<&str>,
    agent_id: &str,
    native_session_id: &str,
    next: Option<(String, TitleSource)>,
) -> Option<TitleObservation> {
    let (title, source) = next?;
    if old_title == Some(title.as_str()) {
        return None;
    }
    Some(TitleObservation {
        agent_id: agent_id.to_string(),
        native_session_id: native_session_id.to_string(),
        title,
        source,
    })
}

pub(super) fn resolve_title_with_source(
    candidates: &[TitleCandidate<'_>],
    agent_id: &str,
    native_session_id: &str,
) -> (String, Option<TitleSource>) {
    match admit_candidates_with_source(candidates.iter().copied(), Some(agent_id)) {
        Some((title, source)) => (title, Some(source)),
        None => (
            placeholder_label(Some(agent_id), "", native_session_id),
            None,
        ),
    }
}

/// Parse a conversation ID like `agent:session` into its components.
pub(super) fn parse_conversation_id(id: &str) -> Option<(&str, &str)> {
    let colon_pos = id.find(':')?;
    Some((&id[..colon_pos], &id[colon_pos + 1..]))
}
