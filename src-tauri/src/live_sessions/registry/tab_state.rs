//! 多 tab 模式的**纯变换**：条目级操作，不碰锁（调用方持有 `sessions` 锁）。

use std::collections::BTreeMap;

use super::core::now_utc;
use super::tabs::TabEventKind;
use super::transition::advance_evidence;
use crate::live_sessions::entry::{SessionEntry, SessionState, TabState, TitleSource};
use crate::live_sessions::evidence::{self, EvidenceCursor, Source};
use crate::live_sessions::state::Signal;
use crate::live_sessions::title;

/// 行级信号是否属于 PTY 生命周期终态（只有它们能结束 tabs 模式的行）。
pub(super) const fn is_terminal_signal(signal: Signal) -> bool {
    matches!(
        signal,
        Signal::Exited | Signal::Failed | Signal::Stopped | Signal::Closed
    )
}

/// tabs 模式下行收到 PTY 终态信号：清空 tab 集合，行级落对应终态并置 `line_ended`。
///
/// 保留行级展示字段（`title` / `title_source` / `native_session_id` / 可见性）作为
/// 侧栏展示与恢复目标；`updated_at` 刷新并写穿。
pub(super) fn end_line_with_tabs(
    entry: &mut SessionEntry,
    signal: Signal,
    declared: Source,
) -> (bool, bool) {
    entry.tabs.clear();
    entry.active_tab = None;
    entry.line_ended = true;
    entry.observations.clear();
    entry.turn = 0;
    // 聚合出来的 Failed 可能来自单个 tab；行结束必须按本次终态信号落状态。
    entry.state = SessionState::Unverified;
    let _ = advance_evidence(
        EvidenceCursor::new(&mut entry.state, &mut entry.observations, &mut entry.turn),
        signal,
        declared,
    );
    entry.updated_at = now_utc();
    (true, true)
}

/// 惰性进入 tab 模式：把行级 native id seed 成首个 tab，迁移证据与标题。
///
/// `User` 标题属于行（不迁入 tab，行级保留）。无 native id 时什么也不做 —— 等事件
/// 真正创建首个 tab（[`ensure_tab`]）时再清理行级坐标，空删除不会破坏单会话不变量。
fn enter_tab_mode(entry: &mut SessionEntry) {
    if entry.has_tabs() {
        return;
    }
    let Some(old_native_id) = entry
        .native_session_id
        .clone()
        .filter(|id| !id.trim().is_empty())
    else {
        return;
    };
    let observations = std::mem::take(&mut entry.observations);
    let old_turn = entry.turn;
    entry.turn = 0;
    let (title, title_source) = if entry.title_source == TitleSource::User {
        (String::new(), TitleSource::Placeholder)
    } else {
        (entry.title.clone(), entry.title_source)
    };
    entry.tabs.insert(
        old_native_id.clone(),
        TabState {
            native_session_id: old_native_id.clone(),
            state: entry.state,
            title,
            title_source,
            turn: old_turn,
            observations,
            last_activity_at: now_utc(),
        },
    );
    entry.active_tab = Some(old_native_id);
}

/// 取目标 tab，不存在则创建（空标题 / `Unverified` / 无观察）。
///
/// 创建首个 tab 即真正进入多 tab 模式：行级轮次坐标冻结清零，状态交给聚合投影。
fn ensure_tab<'a>(entry: &'a mut SessionEntry, native_id: &str) -> &'a mut TabState {
    if entry.tabs.is_empty() {
        entry.observations.clear();
        entry.turn = 0;
    }
    let now = now_utc();
    entry
        .tabs
        .entry(native_id.to_string())
        .or_insert_with(|| TabState {
            native_session_id: native_id.to_string(),
            state: SessionState::Unverified,
            title: String::new(),
            title_source: TitleSource::Placeholder,
            turn: 0,
            observations: Vec::new(),
            last_activity_at: now,
        })
}

/// 升级一个 tab 的标题，返回是否真的改了（行级 [`upgrade_title`] 的 tab 形态）。
///
/// 复用同一套准入 + 覆盖序；额外规则：`Prompt` 只允许给尚无真标题的 tab 命名一次。
pub(super) fn upgrade_tab_title(
    tab: &mut TabState,
    agent_id: Option<&str>,
    source: TitleSource,
    text: &str,
) -> bool {
    if source == TitleSource::Prompt && tab.has_real_title() {
        return false;
    }
    let Some(title) = title::admit(source, text, agent_id) else {
        if tab.title.is_empty() {
            log::debug!(
                "[live_sessions] tab title candidate rejected ({source:?}): {:?}",
                text.chars().take(32).collect::<String>()
            );
        }
        return false;
    };
    if !title::should_upgrade(tab.title_source, source) {
        return false;
    }
    if tab.title == title && tab.title_source == source {
        return false;
    }
    tab.title = title;
    tab.title_source = source;
    true
}

/// 行级展示投影重算 —— tab 模式下 `title` / `title_source` / `state` / `native_session_id`
/// 的唯一写点（**绝不触碰 `updated_at`**：时间戳只由执行路径在 `state` 迁移时刷新）。
///
/// 标题优先级：`User`（保留行级）> active tab 真标题 > 行级上一个真标题（不闪）>
/// `Placeholder`（tabs 空）；状态 = 所有 tab 的聚合（tabs 空且行未结束 → `Unverified`）；
/// native id = active tab（同步持久化恢复目标）。
pub(super) fn refresh_line_projection(entry: &mut SessionEntry) -> bool {
    let previous_title = entry.title.clone();
    let previous_source = entry.title_source;
    let previous_state = entry.state;
    let previous_native = entry.native_session_id.clone();

    if entry.title_source != TitleSource::User {
        let active_title = entry
            .active_tab
            .as_deref()
            .and_then(|id| entry.tabs.get(id))
            .filter(|tab| tab.has_real_title())
            .map(|tab| (tab.title_source, tab.title.clone()));
        if let Some((source, title)) = active_title {
            entry.title = title;
            entry.title_source = source;
        } else if entry.tabs.is_empty() {
            entry.title.clear();
            entry.title_source = TitleSource::Placeholder;
        }
        // tabs 非空且 active 没有真标题：保持现有行级标题（上一个真标题）。
    }

    entry.state = if entry.tabs.is_empty() {
        if entry.line_ended {
            entry.state
        } else {
            SessionState::Unverified
        }
    } else {
        evidence::aggregate_states(entry.tabs.values().map(|tab| tab.state))
            .unwrap_or(SessionState::Unverified)
    };
    entry.native_session_id = entry.active_tab.clone();

    entry.title != previous_title
        || entry.title_source != previous_source
        || entry.state != previous_state
        || entry.native_session_id != previous_native
}

/// 删除 active tab 后的继任者：`last_activity_at` 最大者；同刻按 native id 升序取首。
fn next_active_tab(tabs: &BTreeMap<String, TabState>) -> Option<String> {
    tabs.iter()
        .max_by(|(id_a, a), (id_b, b)| {
            a.last_activity_at
                .cmp(&b.last_activity_at)
                .then_with(|| id_b.cmp(id_a))
        })
        .map(|(id, _)| id.clone())
}

/// 确保目标 tab 存在、刷新其活动时间，并按需升级标题；返回标题是否真的变了。
///
/// `Viewed` / `Renamed` / 权威 tab 事件共用同一套「先确保 tab，再谈标题」的顺序。
fn touch_tab_title(
    entry: &mut SessionEntry,
    native_id: &str,
    title: Option<(TitleSource, &str)>,
) -> bool {
    let now = now_utc();
    let agent_id = entry.agent_id.clone();
    let tab = ensure_tab(entry, native_id);
    tab.last_activity_at = now;
    match title {
        Some((source, text)) => upgrade_tab_title(tab, agent_id.as_deref(), source, text),
        None => false,
    }
}

/// 把一条 tab 族事件应用到条目（调用方已完成终态守卫）。
pub(super) fn apply_tab_event(
    entry: &mut SessionEntry,
    native_id: &str,
    kind: TabEventKind,
    title: Option<(TitleSource, &str)>,
) -> bool {
    if kind == TabEventKind::Deleted {
        // 空行上的 Deleted：没有 seed 目标也没有可删的 tab ⇒ 保持单会话路径（no-op）。
        if entry.tabs.is_empty() && entry.native_session_id.as_deref() != Some(native_id) {
            return false;
        }
    }
    enter_tab_mode(entry);
    match kind {
        TabEventKind::Viewed => {
            let title_upgraded = touch_tab_title(entry, native_id, title);
            entry.active_tab = Some(native_id.to_string());
            refresh_line_projection(entry) || title_upgraded
        }
        TabEventKind::Renamed => {
            let was_empty = entry.tabs.is_empty();
            let title_upgraded = touch_tab_title(entry, native_id, title);
            if was_empty && entry.active_tab.is_none() {
                entry.active_tab = Some(native_id.to_string());
            }
            let projection_changed = refresh_line_projection(entry);
            let active_title_upgraded =
                title_upgraded && entry.active_tab.as_deref() == Some(native_id);
            projection_changed || active_title_upgraded
        }
        TabEventKind::Deleted => {
            if entry.tabs.remove(native_id).is_none() {
                return false;
            }
            if entry.active_tab.as_deref() == Some(native_id) {
                entry.active_tab = next_active_tab(&entry.tabs);
            }
            refresh_line_projection(entry)
        }
    }
}

/// 把一条权威状态信号应用到目标 tab 并重投影行级展示（调用方已确认 `has_tabs()`）。
pub(super) fn apply_authoritative_tab_event(
    entry: &mut SessionEntry,
    native_id: &str,
    title: Option<(TitleSource, &str)>,
    signal: Signal,
) -> bool {
    let previous_state = entry.state;
    // 交互信号（TurnStarted）：用户刚在该 tab 发消息 ⇒ active 切过去；其余信号永不改 active。
    if matches!(signal, Signal::TurnStarted) {
        entry.active_tab = Some(native_id.to_string());
    }
    let title_upgraded = touch_tab_title(entry, native_id, title);
    let outcome = {
        let tab = ensure_tab(entry, native_id);
        advance_evidence(
            EvidenceCursor::new(&mut tab.state, &mut tab.observations, &mut tab.turn),
            signal,
            Source::Hook,
        )
    };
    let active_title_upgraded = title_upgraded && entry.active_tab.as_deref() == Some(native_id);

    // `updated_at` 只跟**行级运行状态迁移**走：聚合 `state` 变了才刷新。标题 / native id /
    // `has_user_input` / `turn_count` 变化照常计入 `row_fact_changed` 决定是否 bump / 落库，
    // 但不单独刷新 `updated_at`（`apply_tab_event` 的查看 / 改名 / 删除同样不碰它）。
    let mut row_fact_changed = false;
    if !entry.has_user_input {
        entry.has_user_input = true;
        row_fact_changed = true;
    }
    if outcome.changed && outcome.turn_finished {
        entry.turn_count = entry.turn_count.saturating_add(1);
        row_fact_changed = true;
    }
    row_fact_changed |= refresh_line_projection(entry);
    if entry.state != previous_state {
        entry.updated_at = now_utc();
    }
    row_fact_changed || active_title_upgraded
}
