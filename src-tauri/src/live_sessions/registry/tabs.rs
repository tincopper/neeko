//! 多 tab 模式的**加锁外壳**：路由判据在这里，纯变换在 [`super::tab_state`]。

use super::core::Registry;
use super::identity::ReportAuthority;
use super::tab_state::{apply_authoritative_tab_event, apply_tab_event};
use super::transition::line_has_ended;
use crate::live_sessions::entry::{SessionEntry, TitleSource};
use crate::live_sessions::state::Signal;

/// tab 族事件种类（`session_viewed` / `session_renamed` / `session_deleted`）。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TabEventKind {
    /// 用户切到 / 已读某个 tab（`session.viewed`）。
    Viewed,
    /// CLI 给某个 tab 改名（`session.renamed`）。
    Renamed,
    /// 某个 tab 被删除（`session.deleted`）。
    Deleted,
}

impl Registry {
    /// tab 路由的统一加锁外壳：trim + 空判 + 终态守卫 + 单次 `mutate` + 锁外收尾。
    ///
    /// `require_tabs = true` 时额外要求行已进入 tab 模式（权威 tab 事件的守卫）。
    /// 路由判据（单会话 / tab）由 [`Registry::report_authoritative_signal`] 承担，
    /// 调用方不再需要读 `has_tabs` —— 少一个公开谓词，也少一处 TOCTOU。
    fn route_tab(
        &self,
        session_id: &str,
        native_id: &str,
        require_tabs: bool,
        op: &str,
        apply: impl FnOnce(&mut SessionEntry, &str) -> bool,
    ) -> bool {
        let native_id = native_id.trim();
        if native_id.is_empty() {
            return false;
        }
        let applied = self.mutate(session_id, |entry| {
            if line_has_ended(entry) || (require_tabs && !entry.has_tabs()) {
                return false;
            }
            apply(entry, native_id)
        });
        self.finish(session_id, applied, op)
    }

    /// tab 族事件路由（`session_viewed` / `session_renamed` / `session_deleted`）。
    ///
    /// 首个 tab 族事件让行惰性进入多 tab 模式：若行级已记有 native id，把它 seed 成首个
    /// tab（证据与标题随之迁移，`User` 标题不迁移）；此后行级状态 / 标题 / native id
    /// 只由 [`refresh_line_projection`] 投影。PTY 已结束的行被终态守卫吸收。
    ///
    /// 返回 `true` 当且仅当这次事件造成了可见变化（行级投影变化，或 User 标题遮蔽下的
    /// active tab 标题变化），调用方据此 bump 一次版本号。
    pub fn report_tab_event(
        &self,
        session_id: &str,
        native_id: &str,
        kind: TabEventKind,
        title: Option<(TitleSource, &str)>,
    ) -> bool {
        self.route_tab(
            session_id,
            native_id,
            false,
            "report_tab_event",
            |entry, id| apply_tab_event(entry, id, kind, title),
        )
    }

    /// 权威状态信号的**统一入口**：路由判据（tab / 单会话）住在这里，调用方不判。
    ///
    /// - tab 模式 ⇒ [`Registry::report_authoritative_tab`]（只更新目标 tab）；
    /// - 单会话 ⇒ 先按 [`ReportAuthority::Authoritative`] 记录 / 改绑 native id，再走
    ///   既有 [`Registry::report_authoritative`]（路径逐字不变）。
    ///
    /// `resolve_title` 是**延后执行**的标题解析闭包：单会话路径必须先写 native id
    /// （换会话可能清掉旧标题）再解析，tab 路径无此约束 —— 由本方法按分支安排时机，
    /// 调用方不需要知道顺序。
    ///
    /// 两条腿之间仍有一次「读 `has_tabs` → 写」的窗口，但两条写入口各自带 tab 守卫
    /// （`record_native_session_id` 拒绝 tabs 模式改绑、`report_authoritative_tab` 要求
    /// tabs 模式），窗口内切换以注册表最新状态为准，不会写出半套身份。
    pub fn report_authoritative_signal(
        &self,
        session_id: &str,
        native_id: &str,
        signal: Signal,
        resolve_title: impl FnOnce() -> Option<(TitleSource, String)>,
    ) -> bool {
        if self.has_tabs(session_id) {
            let resolved = resolve_title();
            let title = resolved
                .as_ref()
                .map(|(source, text)| (*source, text.as_str()));
            self.report_authoritative_tab(session_id, native_id, title, signal)
        } else {
            self.record_native_session_id(session_id, native_id, ReportAuthority::Authoritative);
            let resolved = resolve_title();
            let title = resolved
                .as_ref()
                .map(|(source, text)| (*source, text.as_str()));
            self.report_authoritative(session_id, title, signal)
        }
    }

    /// 多 tab 模式下的权威状态事件（`turn_started` / `turn_finished` / 审批请求 / 失败）。
    ///
    /// 只处理已进入 tab 模式的行（`has_tabs()`；单会话路径逐字不变）。事件只更新目标
    /// tab；行级状态 = 所有 tab 的聚合。[`Signal::TurnStarted`] 是用户交互信号，会把
    /// active 切到该 tab；`TurnFinished` / 审批 / 失败永不改 active（后台完成不抢标题）。
    /// 返回 `true` 当且仅当行级可见事实有变化。
    pub fn report_authoritative_tab(
        &self,
        session_id: &str,
        native_id: &str,
        title: Option<(TitleSource, &str)>,
        signal: Signal,
    ) -> bool {
        self.route_tab(
            session_id,
            native_id,
            true,
            "report_authoritative_tab",
            |entry, id| apply_authoritative_tab_event(entry, id, title, signal),
        )
    }
}
