//! 只读投影：快照、单条查询、标题解析目标、hook 会话解析。
//!
//! 一律持锁做 `HashMap` 查表 / 克隆（模块不变量 4），不写任何状态。

use super::core::Registry;
use super::identity::matches_native_session;
use super::transition::line_has_ended;
use crate::live_sessions::entry::{SessionEntry, SessionKind, TabState};

impl Registry {
    /// 按 id 取一条条目的快照（点击恢复时读 agent / native id / cwd）。
    #[must_use]
    pub fn entry(&self, session_id: &str) -> Option<SessionEntry> {
        self.guard().get(session_id).cloned()
    }

    /// 标题解析所需的最小只读视图：`(目标是否已有真标题, agent_id)`。
    ///
    /// tab 模式看目标 tab，单会话看行级。唯一消费者是 `wiring::hooks::resolve_title`
    /// —— 让它不必克隆整个 [`SessionEntry`]（含 `tabs` 与全部 `observations`）就能拿到
    /// 这两个字段，tab 形状也不必泄漏到接线层。未知会话 → `None`。
    #[must_use]
    pub fn title_target(
        &self,
        session_id: &str,
        native_id: &str,
    ) -> Option<(bool, Option<String>)> {
        let native_id = native_id.trim();
        self.guard().get(session_id).map(|entry| {
            let has_real_title = if entry.has_tabs() {
                entry
                    .tabs
                    .get(native_id)
                    .is_some_and(TabState::has_real_title)
            } else {
                entry.has_real_title()
            };
            (has_real_title, entry.agent_id.clone())
        })
    }

    /// 这条会话是否已经绑定了 agent（**廉价读**：锁内 `HashMap` 查一次，不 clone 条目）。
    ///
    /// 唯一消费者是 watcher 的**每拍**（100ms）前台探测判据。用 [`Registry::entry`] 会
    /// 每拍克隆一份 `SessionEntry`（含 `observations` 向量），而这里只需要一个 `bool`。
    ///
    /// 未知会话答 `false`：没有条目 ⇒ 没有身份（不给幽灵行）。
    ///
    /// 两个消费者都是**本 crate 内**的每拍路径（watcher 的前台探测判据、`report_terminal_input`
    /// 的热路径短路），所以它是 `pub(crate)`：不给 crate 外开一个「身份判据」的第二个入口。
    #[must_use]
    pub(crate) fn session_has_agent(&self, session_id: &str) -> bool {
        self.guard()
            .get(session_id)
            .is_some_and(|entry| entry.agent_id.is_some())
    }

    /// 该行是否已进入多 tab 模式（**仅 crate 内分派用**）。
    ///
    /// 未知会话答 `false`（与 `session_has_agent` 同口径：不给幽灵行）。
    /// 外部路由请用 [`Registry::report_authoritative_signal`]，不要自己读这个谓词。
    #[must_use]
    pub(super) fn has_tabs(&self, session_id: &str) -> bool {
        self.guard()
            .get(session_id)
            .is_some_and(|entry| entry.has_tabs())
    }

    /// 快照（wire 前的条目列表）。
    ///
    /// **不做单元过滤**：快照要同时服务三种视图（侧栏按单元、tab 标题、连接页），
    /// 各视图的分组口径不同；过滤与分组统一在前端 selector 里按 `workspaceKey` 等值完成
    /// （红线 12：不拼路径前缀、不比路径）。后端只保证「一份完整、稳定排序的快照」。
    /// 排序：先按单元（`workspace.key()`），单元内**运行优先组**（`running` / `awaitingApproval`）
    /// 整体在前，同组内按 `updated_at`（最近一次运行状态变化时刻）倒序，最后用 id 兜底保证稳定。
    ///
    /// 被点击 / 查看本身不刷新 `updated_at`（见 `SessionEntry::updated_at`），所以查看一条
    /// 空闲会话不会把它顶到运行中的会话前面，也不会刷新行尾相对时间。
    #[must_use]
    pub fn snapshot(&self) -> Vec<SessionEntry> {
        let mut entries: Vec<SessionEntry> = self.guard().values().cloned().collect();
        entries.sort_by_cached_key(|entry| {
            (
                entry.workspace.key(),
                std::cmp::Reverse(entry.state.is_busy()),
                std::cmp::Reverse(entry.updated_at),
                entry.session_id.clone(),
            )
        });
        entries
    }

    /// 这个成员此刻**真的有进程**的会话 id；`None` = 没有。
    ///
    /// # 为什么活性只能问这里
    ///
    /// 进程自然退出会整行删除条目（`wiring::pty::on_exit`），显式关闭会把状态置为
    /// `Stopped` 但保留行（那是「点回来」的入口）—— 两种都满足 `state.is_terminal()`。
    /// 而 `terminal_router::TerminalRouter` 的路由表**不**在自然退出时摘除（退出路径只有
    /// 注册表句柄），所以那里答的是「这个 id 曾经登记过」，拿它当活性会得到「死会话可点」。
    #[must_use]
    pub fn live_session_for_member(&self, team_id: &str, member_id: &str) -> Option<String> {
        self.guard()
            .values()
            .find(|entry| {
                !entry.state.is_terminal() && entry.attribution.is_member_of(team_id, member_id)
            })
            .map(|entry| entry.session_id.clone())
    }

    /// 为一次缺少 `neeko_session_id` 的 hook 上报解析 live 目标（仅 daemon-hook CLI 使用）。
    ///
    /// 先按 native id 精确命中已绑定存活行（不要求 cwd）；否则在非空 `cwd` 且同 `agent_id`
    /// 的未绑定存活终端中，唯一候选直接返回，多候选取 `last_input_seq` 非零且唯一最大者，
    /// 仍歧义返回 `None`。
    #[must_use]
    pub fn resolve_hook_session(
        &self,
        agent_id: &str,
        native_session_id: &str,
        cwd: Option<&str>,
    ) -> Option<String> {
        let agent_id = agent_id.trim();
        let native_id = native_session_id.trim();
        if agent_id.is_empty() || native_id.is_empty() {
            return None;
        }
        let sessions = self.guard();
        if let Some((id, _)) = sessions.iter().find(|(_, entry)| {
            !line_has_ended(entry) && matches_native_session(entry, agent_id, native_id)
        }) {
            return Some(id.clone());
        }
        let cwd = cwd.map(str::trim).filter(|cwd| !cwd.is_empty())?;
        let candidates: Vec<&SessionEntry> = sessions
            .values()
            .filter(|entry| {
                !line_has_ended(entry)
                    && entry.kind == SessionKind::Terminal
                    && entry.agent_id.as_deref() == Some(agent_id)
                    && entry.cwd == cwd
                    && entry.native_session_id.is_none()
            })
            .collect();
        match candidates.as_slice() {
            [] => None,
            [only] => Some(only.session_id.clone()),
            many => {
                let max_seq = many
                    .iter()
                    .map(|entry| entry.last_input_seq)
                    .filter(|&seq| seq > 0)
                    .max()?;
                let mut best = many.iter().filter(|entry| entry.last_input_seq == max_seq);
                let only = best.next()?;
                if best.next().is_some() {
                    None
                } else {
                    Some(only.session_id.clone())
                }
            }
        }
    }
}
