//! 信号驱动的**状态转移入口**：规则核心在 [`super::transition`]，本模块只做加锁外壳。

use super::core::Registry;
use super::report::upgrade_title;
use super::tab_state::{end_line_with_tabs, is_terminal_signal};
use super::transition::{apply_transition, arbitrated_state};
use crate::live_sessions::entry::TitleSource;
use crate::live_sessions::evidence::Source;
use crate::live_sessions::state::Signal;

impl Registry {
    /// 应用一条直接信号（chat 事件 / 终止等）。返回「状态是否真的变了」
    /// （调用方据此决定是否发变更事件）。
    ///
    /// 未知会话 → `false` + `log::debug!`（不建条目）；状态未变 / 信号被吸收 → `false`。
    pub fn apply(&self, session_id: &str, signal: Signal) -> bool {
        self.apply_signal(session_id, signal, false)
    }

    /// 输出推断唯一能说的一句话：**刚刚有输出**。
    ///
    /// 没有 `signal` 参数是刻意的。旧签名接 `Signal`，于是 `TurnFinished` 也能从这条
    /// 路进来 —— 那正是"安静 1.5 秒 ⇒ 这一轮结束了"的实现形状。删掉参数之后，
    /// 「输出推断不判完成」不再是文档里的约定，而是**调不出来**。
    ///
    /// 它带 `Source::Activity`（rank 最低），所以同一轮里 hook / CLI 的结论自动胜过它 ——
    /// 不需要另设一道门。
    ///
    /// **agent 行的字节活动一律拒收**（`agent_id.is_some()`）：agent TUI 空闲时的光标闪烁
    /// 会持续输出，而 CLI 永远占着前台 —— 这条腿在那里不携带信息（`live-sessions-state.md`
    /// §12）。守卫在 [`Registry::apply_signal`] 里，生产者照旧每拍调用。
    pub fn apply_activity(&self, session_id: &str) -> bool {
        self.apply_signal(session_id, Signal::TurnStarted, true)
    }

    /// 输出推断**撤诉**：这一轮不再有"刚刚在动"的证据。
    ///
    /// 与 `apply_activity` 是一对：那条说"我在动"，这条说"我不知道了"。生产者
    /// （`wiring::pty` 的静默窗口）负责判断什么时候撤，仲裁里**没有时间判定**。
    ///
    /// 撤诉后如果本轮再无别的观察，仲裁给 `Unverified` —— 纯 shell 在空闲时应当显示
    /// 「未知」而不是「就绪」：没人告诉过我们它空闲，我们只知道它没在输出。
    pub fn revoke_activity(&self, session_id: &str) -> bool {
        let outcome = self.mutate(session_id, |entry| {
            if entry.state.is_terminal() {
                return (false, false);
            }
            // tabs 模式下状态只认 tab 事件；行级观察/状态冻结，撤诉不得重仲裁。
            if entry.has_tabs() {
                return (false, false);
            }
            // 与 `apply_activity` 同一条守卫：身份升级后字节活动整段静默
            // （`live-sessions-state.md` §12：一个来源只允许在它真的携带信息的地方发言）。
            if entry.agent_id.is_some() {
                return (false, false);
            }
            let turn = entry.turn;
            entry
                .observations
                .retain(|o| !(o.source == Source::Activity && o.turn == turn));
            // 没有观察可删也照样仲裁：撤诉是**幂等的状态同步**，不是"有东西可删才做事"。
            // 提前返回会让「state 与观察不一致」的形态永久留着（见 `mark_entry_user_activity`）。
            let next = arbitrated_state(&entry.observations, turn);
            if next == entry.state {
                return (false, false);
            }
            entry.state = next;
            // 安静撤诉不是运行活动：只改状态点，不刷新 `updated_at`（也不写穿）。
            // **永不写穿**：撤诉能产生的状态只有 `Unverified`（终态在函数开头就短路了），
            // 而它落库投影成 `Running`（`cursor::from_entry`）—— 「运行中 → 未知」在库里
            // 一个字节都没变。这条路径的调用频率是"每安静一个窗口"（2s），写一次就是一次
            // 纯浪费的 SELECT + UPSERT（红线 3 取向）。
            (true, false)
        });
        // 与 `apply_signal` 同一条收尾：变了才 bump（撤诉是一次真实的状态变化）。
        match outcome {
            None => {
                log::debug!(
                    "[live_sessions] dropped activity revoke for unknown session: {session_id}"
                );
                false
            }
            Some((changed, persist)) => {
                if changed {
                    self.bump();
                    if persist {
                        self.persist_entry(session_id);
                    }
                }
                changed
            }
        }
    }

    fn apply_signal(&self, session_id: &str, signal: Signal, from_activity: bool) -> bool {
        let mut ignored_in_tabs = false;
        // 外层 `None` = 会话未知；内层 `(changed, persist)` = 状态是否变、是否该写穿。
        let outcome = self.mutate(session_id, |entry| {
            // **来源的发言范围**（`live-sessions-state.md` §12）：agent TUI 空闲时光标闪烁
            // 持续输出 ⇒ 字节活动不携带信息。守卫放注册表而不是生产者：生产者（reader /
            // io 线程）不知道身份什么时候变，而「一个来源只在它真的携带信息的地方发言」
            // 本来就是仲裁层的规则。生产者照旧每拍调用，代价只是一次空调用。
            if from_activity && entry.agent_id.is_some() {
                return (false, false);
            }
            // `apply` 与 `apply_activity` 的差别只剩"谁说的"：前者是 CLI 的结构化上报，
            // 后者是输出推断。**没有门** —— 门要回答的"那条真事实还作数吗"由轮次坐标回答。
            // 先算出来：tabs 模式的行终止也要按同一来源记账（`Stopped` 的来源由它决定）。
            let declared = if from_activity {
                Source::Activity
            } else {
                Source::Cli
            };
            // tabs 模式：只有 PTY 终止信号能结束这一行；非终态行级信号一律忽略，
            // 避免行级状态机与 tab 聚合互相覆盖。
            if entry.has_tabs() {
                if is_terminal_signal(signal) {
                    return end_line_with_tabs(entry, signal, declared);
                }
                ignored_in_tabs = true;
                return (false, false);
            }
            let outcome = apply_transition(entry, session_id, signal, declared);
            // PTY 进程退出 / 会话关闭：行进终态，此后迟到的 tab 族事件不得再复活它。
            if is_terminal_signal(signal) && entry.state.is_terminal() {
                entry.line_ended = true;
            }
            outcome
        });
        if ignored_in_tabs {
            log::debug!("[live_sessions] ignored row-level {signal:?} in tab mode: {session_id}");
        }
        match outcome {
            None => {
                log::debug!("[live_sessions] dropped {signal:?} for unknown session: {session_id}");
                false
            }
            Some((changed, persist)) => {
                if changed {
                    self.bump();
                    if persist {
                        self.persist_entry(session_id);
                    }
                }
                changed
            }
        }
    }

    /// 权威 hook 事件：一次加锁内升级标题 / 置位 / 记一条 `Source::Hook` 观察并仲裁。
    ///
    /// 只有 `turn_completed` / 审批请求 / 失败会走这里；纯信息事件仍走 [`Registry::report`]，
    /// 不得影响状态。权威事件本身就是「用户相关的会话事实」，因此同时置位
    /// `has_user_input`，不额外暴露一个恒为 `true` 的调用参数。
    pub fn report_authoritative(
        &self,
        session_id: &str,
        title: Option<(TitleSource, &str)>,
        signal: Signal,
    ) -> bool {
        let outcome = self.mutate(session_id, |entry| {
            // tabs 模式：行级状态 / 标题只由 `refresh_line_projection` 投影。
            // `report_authoritative_signal` 已按 `has_tabs` 分派，这里是**并发窗口的兜底**
            // —— 路由读与写入不在同一把锁里，窗口内从单会话切到 tab 模式时，本入口
            // 不得把行级 `state` 写出与 tab 聚合不一致的值（§15 不变量）。
            if entry.has_tabs() {
                return false;
            }
            let mut changed = false;
            if let Some((source, text)) = title {
                changed |= upgrade_title(entry, source, text);
            }
            if !entry.has_user_input {
                entry.has_user_input = true;
                changed = true;
            }
            // hook 是权威上报入口：声明的来源就是 `Hook`。
            let (state_changed, _) = apply_transition(entry, session_id, signal, Source::Hook);
            // `updated_at` 已由 `apply_transition` 在行状态真实迁移时刷新；纯标题 / 可见性变化不碰它。
            changed |= state_changed;
            // 权威事件（每回合一次）同时携带标题与可见性；写穿由 `persist_entry` 在闸门内
            // 重新投影（未列出的会话仍由 `from_entry` 返回 `None` 挡掉）。
            changed
        });
        match outcome {
            None => {
                log::debug!(
                    "[live_sessions] authoritative event for unknown session: {session_id}"
                );
                false
            }
            Some(changed) => {
                if changed {
                    self.bump();
                    self.persist_entry(session_id);
                }
                changed
            }
        }
    }
}
