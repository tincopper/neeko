//! 会话状态的**证据与仲裁**（纯函数，无 IO、无锁、无时钟）。
//!
//! # 为什么需要这一层
//!
//! 状态的来源有五条，质量差一个量级：
//!
//! | 来源 | 事实强度 | 覆盖面 |
//! | --- | --- | --- |
//! | [`Source::Hook`] | CLI 显式 hook 事件（`turn_completed` / 审批 / 失败） | 8 个受支持 CLI，需用户装 hook |
//! | [`Source::Process`] | 进程退出 / 会话关闭（退出码） | 所有 PTY |
//! | [`Source::Cli`] | CLI 自己的**结构化**上报：字节流里的 OSC（`ESC]7501;state=working`）或 chat 事件流 | `codex` 的 OSC；chat 会话的事件流 |
//! | [`Source::Screen`] | 屏幕形状（herdr 那一类规则） | **尚未实现**，且只允许用于纯 PTY |
//! | [`Source::Activity`] | 输出活动 —— 只能说明「刚刚有东西在动」 | 所有 PTY |
//!
//! 五条都要能说话，就必须有一个地方回答「现在该信谁」。改造前这个答案是散在四处的：
//! 一张 45 行的状态转移表、`wiring::pty` 的 1500ms 静默推断、`apply_activity` 的特例分支，
//! 以及一个**永不复位**的布尔。四处各自都对，合起来没有一个地方能回答「该信谁」。
//!
//! # 根因：观察没有「这是哪一轮的」
//!
//! 没有轮次坐标时，一条 `turn_completed` 一旦写入就必须**永久**压制后续推断（否则下一轮
//! 开始前它会被改回去），于是只能做成单向门；也因为没有轮次，推断无法判断自己手里的事实
//! 是否仍然新鲜，只能靠时间阈值勉强调节 —— 而时间阈值与事实无关。
//!
//! 补上 `turn` 之后，两件事都自然成立：旧轮次的观察自动失效（不需要门），
//! 新轮次的观察自动获得发言权（不需要复位）。
//!
//! # 这一层的边界
//!
//! - **不做时间判定**：`at` 只用于同 rank 内「谁更新」，不用于「是否过期」。
//!   过期是轮次的事，不是时钟的事。
//! - **信号语义只有一份映射**：`Signal` → `Source` / 观察的映射集中在
//!   [`source_of`] / [`state_of`]（接线层只负责传入调用方声明的 `Source`）。
//! - **返回 `Option`**：`None` = 没有可用的证据。把它显示成什么由调用方决定 ——
//!   今天的答案是 `SessionState::Unverified`（"我们不知道"），而不是 `Ready`。
//!   保持 `Option` 让本模块与词表解耦：判定是判定，词表是词表。

use crate::live_sessions::entry::SessionState;
use crate::live_sessions::state::Signal;

/// 一条状态观察的**来源**。
///
/// 顺序即优先级（见 [`Source::rank`]）：`Process > Hook > Cli > Screen > Activity`。
/// 新增一种来源 = 加一个 variant + 一处 rank + 一条顺序用例，**不改 [`arbitrate`]**。
///
/// # 为什么 `Process` 在最前
///
/// 进程退出是**所有来源里最硬的事实**：它不需要任何解释、也不可能被"下一轮开始了"推翻。
/// 它只产生终态（`Failed` / `Stopped`），而终态本身是跨轮次吸收的（见 [`arbitrate`]），
/// 所以 rank 在这里只是"多个终态同时存在时听谁的"的次序。
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum Source {
    /// 输出活动推断。**只能说明「刚刚有东西在动」**，不能说明一轮结束了。
    Activity,
    /// 屏幕形状规则（尚未实现）。只允许用于纯 PTY，且不得宣告"这一轮结束了"。
    Screen,
    /// CLI 自己的**结构化**上报：OSC 状态播报，或 chat 事件流里的回合事件。
    ///
    /// 两者归一类是因为**可信度相同**（都是 CLI 自己按协议说的，不是我们猜的），
    /// 而它们从不同时会话上并存（一个是 terminal，一个是 chat）。
    Cli,
    /// CLI hook 显式上报。比 `Cli` 更强：它带归属与事件语义，且能跨 TUI 重绘。
    Hook,
    /// 进程退出 / 会话关闭。最硬的事实，只产生终态。
    Process,
}

impl Source {
    /// 优先级（大者胜）。`Ord` 派生自变体顺序，但显式给一个 rank 是为了让
    /// "顺序变了"这件事在代码里可见、在用例里可断言 —— 派生序只是巧合的载体。
    #[must_use]
    pub const fn rank(self) -> u8 {
        match self {
            Self::Activity => 1,
            Self::Screen => 2,
            Self::Cli => 3,
            Self::Hook => 4,
            Self::Process => 5,
        }
    }
}

/// 一条观察：**某个来源在某一轮里声称状态是什么**。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Observation {
    /// 该来源声称的状态。
    pub state: SessionState,
    /// 谁说的。
    pub source: Source,
    /// 说的是第几轮（`0` = 会话刚注册、还没有任何一轮开始）。
    pub turn: u32,
    /// 何时说的（epoch 毫秒，**只用于同 rank 内的先后**，不用于过期判定）。
    pub at: i64,
}

/// 一条证据坐标：`state` / `observations` / `turn` 三者恒同进同退。
///
/// [`crate::live_sessions::entry::SessionEntry`]（单会话行）与
/// [`crate::live_sessions::entry::TabState`]（一个 tab）都持有这三项；判定核心
/// `registry::advance_evidence` 只收一个 `EvidenceCursor`，两个形态不各写一份策略。
#[derive(Debug)]
pub struct EvidenceCursor<'a> {
    /// 当前状态。
    pub state: &'a mut SessionState,
    /// 当前还作数的观察（每来源每轮至多一条）。
    pub observations: &'a mut Vec<Observation>,
    /// 当前轮次。
    pub turn: &'a mut u32,
}

impl<'a> EvidenceCursor<'a> {
    /// 组装一个证据坐标视图。
    #[must_use]
    pub const fn new(
        state: &'a mut SessionState,
        observations: &'a mut Vec<Observation>,
        turn: &'a mut u32,
    ) -> Self {
        Self {
            state,
            observations,
            turn,
        }
    }
}

/// 一条信号从某个入口进来时，该记成哪个来源的观察（**唯一**映射点）。
///
/// # 为什么按信号分而不是按调用点分
///
/// 同一个 `Signal::Failed` 可能来自 hook、OSC、chat 流或进程退出码 —— 调用点有四个，
/// 语义只有一个。按调用点分会让"同一条事实在不同入口有不同可信度"，而那是无法自证的分歧。
///
/// # 三条规则
///
/// | 信号 | 来源 | 理由 |
/// | --- | --- | --- |
/// | `Exited` / `Closed` | [`Source::Process`] | 进程不在了，这是最硬的事实 |
/// | `Failed` | [`Source::Hook`] | 失败只可能被"显式上报"，没有谁从静默里推出失败 |
/// | `TurnStarted` / `TurnFinished` / 审批 | 看调用方声明 | 这是唯一"谁说的"真正影响可信度的一组 |
///
/// 所以第三类由调用方给出 [`Source`]，其余三类由信号本身决定 —— 这样调用点不可能把
/// `Failed` 说成"输出推断出来的"。
#[must_use]
pub const fn source_of(signal: Signal, declared: Source) -> Source {
    match signal {
        Signal::Exited | Signal::Closed => Source::Process,
        Signal::Failed => Source::Hook,
        _ => declared,
    }
}

/// 这条信号是否开启新一轮（`TurnStarted` 才是）。
#[must_use]
pub const fn starts_turn(signal: Signal) -> bool {
    matches!(signal, Signal::TurnStarted)
}

/// 信号 + 入口 → 观察。**唯一**构造点。
///
/// 返回的 `Observation.turn` 是**观察所属的轮次**，由调用方传入（它知道当前轮）。
#[must_use]
pub const fn observation_of(
    signal: Signal,
    declared: Source,
    turn: u32,
    state: SessionState,
    at: i64,
) -> Observation {
    Observation {
        state,
        source: source_of(signal, declared),
        turn,
        at,
    }
}

/// 一条信号**声称**的状态（`None` = 这条信号不产生声称）。
///
/// # 为什么不是 `reduce(state, signal)`
///
/// `reduce` 把两件事混在一起：这条信号说了什么（声称），以及"信不信它"（优先级）。
/// 仲裁模型接管后者之后，前者就该是一个不依赖当前状态的纯映射 —— 否则"谁说得对"
/// 会被"当时我们以为是什么"污染。
///
/// 只有两处需要看当前状态，它们是**规则**而不是巧合，各自写明：
///
/// 1. 终态吸收由 [`arbitrate`] 承担（跨轮次），不在这里；
/// 2. `ApprovalResolved` 在**没有待审批**时是噪声（用户误点 / 迟到回执）——
///    那条规则留在 [`state_of`] 的调用点（`registry::evidence_state_of`），
///    因为它判据是"当前是否真的在等审批"。
#[must_use]
pub const fn state_of(signal: Signal) -> Option<SessionState> {
    match signal {
        // 注册不产生观察：`SessionEntry::new` 直接把状态定为 `Ready`。
        // 把 `Created` 记成一条 `Ready` 观察会让"刚注册"看起来像"有人宣告了空闲"。
        Signal::Created => None,
        Signal::TurnStarted => Some(SessionState::Running),
        Signal::TurnFinished => Some(SessionState::Ready),
        Signal::ApprovalRequested => Some(SessionState::AwaitingApproval),
        Signal::ApprovalResolved => Some(SessionState::Running),
        Signal::Failed => Some(SessionState::Failed),
        Signal::Stopped | Signal::Exited | Signal::Closed => Some(SessionState::Stopped),
    }
}

/// 把一条观察记进列表：**同一轮同一来源只留最新一条**，并丢掉过期轮次。
///
/// 这两件事都必须在这里做，因为列表是"当前还作数的事实"而不是日志：
///
/// - 同一来源对同一轮只会有一个结论（它改主意了，就以最后一条为准）；
/// - 旧轮次的观察**立即失效**（design §3.3）—— 这正是单向门不再需要的原因。
///
/// 上限因此是 `Source` 的变体数，不需要额外的容量保护。
pub fn record(observations: &mut Vec<Observation>, observation: Observation) {
    observations.retain(|o| o.turn >= observation.turn);
    if let Some(existing) = observations
        .iter_mut()
        .find(|o| o.turn == observation.turn && o.source == observation.source)
    {
        *existing = observation;
        return;
    }
    observations.push(observation);
}

/// 这条观察是否**开启新一轮**。
///
/// 只有 rank ≥ [`Source::Screen`] 的来源能翻轮（design §10 决定 3）：输出活动持续不断，
/// 若它也能翻轮，每翻一次就把 hook / OSC 的真事实冲掉 —— 那正是"看起来一直在跑"的成因。
///
/// 返回新轮次（`turn + 1`）或原轮次。`TurnFinished` 等**不**翻轮：它们属于当前轮。
#[must_use]
pub const fn turn_after(current: u32, source: Source, starts_turn: bool) -> u32 {
    if starts_turn && source.rank() >= Source::Screen.rank() {
        current.saturating_add(1)
    } else {
        current
    }
}

/// 在给定观察集合里选出**当前该采用的状态**。
///
/// 返回 `None` = 没有任何可用证据（调用方据此显示「未知」，而不是「就绪」）。
///
/// # 三条规则（顺序即优先级）
///
/// 1. **终态吸收**：任何轮次的 `Failed` / `Stopped` 都优先。进程死了不会因为"下一轮开始了"
///    而复活 —— 这条原来是 `state::reduce` 里的一个 match 臂，现在是一个仲裁规则。
/// 2. **只看当前轮**：`turn` 不匹配的观察不参与（这就是"观察带轮次"的全部收益）。
/// 3. **rank 高者胜，同 rank 取更新**：`at` 只在同 rank 内比较。
///
/// # 为什么规则 1 在规则 2 之前
///
/// 反过来（先按轮次过滤）会让一条上一轮的 `Stopped` 被本轮的任何观察盖掉，
/// 于是"进程已经退出"会被"刚有一行输出"翻供 —— 那正是我们要删掉的那类谎。
#[must_use]
pub fn arbitrate(observations: &[Observation], turn: u32) -> Option<SessionState> {
    // 规则 1：终态吸收（跨轮次）。
    let terminal = observations
        .iter()
        .filter(|candidate| candidate.state.is_terminal())
        .max_by_key(|candidate| (candidate.source.rank(), candidate.at));
    if let Some(winner) = terminal {
        return Some(winner.state);
    }

    // 规则 2 + 3：当前轮里 rank 最高、同 rank 最新。
    observations
        .iter()
        .filter(|candidate| candidate.turn == turn)
        .max_by_key(|candidate| (candidate.source.rank(), candidate.at))
        .map(|candidate| candidate.state)
}

/// 聚合优先级秩：`AwaitingApproval > Running > Failed > Ready > Unverified > Stopped`。
///
/// 唯一优先级表；改顺序必须同时改 `aggregate_states` 的优先级矩阵用例。
const fn aggregate_rank(state: SessionState) -> u8 {
    match state {
        SessionState::AwaitingApproval => 5,
        SessionState::Running => 4,
        SessionState::Failed => 3,
        SessionState::Ready => 2,
        SessionState::Unverified => 1,
        SessionState::Stopped => 0,
    }
}

/// 行级状态 = 所有 tab 状态的聚合投影（纯函数，无 IO、无锁、无时钟）。
///
/// 优先级：`AwaitingApproval > Running > Failed > Ready > Unverified > Stopped`。
/// 空输入 → `None`（调用方按 `Unverified` 处理）。
///
/// 「全部终态才 `Stopped`」的精确含义：全部 tab 都是 `Stopped` 才 `Stopped`；
/// 若存在 `Failed`（也是终态）则 `Failed` 胜出；混有非终态则非终态胜出。
#[must_use]
pub fn aggregate_states(states: impl IntoIterator<Item = SessionState>) -> Option<SessionState> {
    states
        .into_iter()
        .max_by_key(|state| aggregate_rank(*state))
}

#[cfg(test)]
mod tests {

    use super::*;
    use SessionState::{AwaitingApproval, Failed, Ready, Running, Stopped};

    fn observation(state: SessionState, source: Source, turn: u32, at: i64) -> Observation {
        Observation {
            state,
            source,
            turn,
            at,
        }
    }

    /// 顺序只有一处定义：改 rank 必须同时改这条用例。
    #[test]
    fn source_priority_is_documented_order() {
        let ordered = [
            Source::Activity,
            Source::Screen,
            Source::Cli,
            Source::Hook,
            Source::Process,
        ];
        for pair in ordered.windows(2) {
            assert!(
                pair[0].rank() < pair[1].rank(),
                "{:?} 必须弱于 {:?}",
                pair[0],
                pair[1]
            );
        }
    }

    /// 空集 ⇒ 没有证据。这是整个改动的核心：**不猜**。
    #[test]
    fn no_observations_means_no_evidence() {
        assert_eq!(arbitrate(&[], 0), None);
        // 有观察但都不在当前轮，也等于没有证据（旧轮次不能替本轮发言）。
        let stale = [observation(Running, Source::Hook, 1, 100)];
        assert_eq!(arbitrate(&stale, 2), None);
    }

    /// hook 胜过同轮的输出推断 —— 这就是"有 hook 时终端不参与"的机器形式。
    #[test]
    fn hook_beats_activity_in_the_same_turn() {
        let observations = [
            observation(Running, Source::Activity, 3, 900),
            observation(Ready, Source::Hook, 3, 100), // 更旧也不影响：rank 先比
        ];
        assert_eq!(arbitrate(&observations, 3), Some(Ready));
    }

    /// 新一轮开始后，上一轮的 hook 结论自动失效 —— 单向门因此可以删除。
    #[test]
    fn a_new_turn_retires_the_previous_turns_verdict() {
        let observations = [
            observation(Ready, Source::Hook, 1, 100), // 上一轮：说完了
            observation(Running, Source::Activity, 2, 200), // 本轮：还在动
        ];
        assert_eq!(arbitrate(&observations, 2), Some(Running));
    }

    /// 同 rank 取更新的一条（`at` 只在同 rank 内比较）。
    #[test]
    fn later_observation_wins_within_the_same_rank() {
        let observations = [
            observation(Running, Source::Cli, 1, 100),
            observation(Ready, Source::Cli, 1, 200),
        ];
        assert_eq!(arbitrate(&observations, 1), Some(Ready));
    }

    /// 低 rank 但**更新**的观察不得翻供高 rank 的结论 —— 否则 hook 白装了。
    #[test]
    fn a_fresher_low_rank_observation_never_overrides_a_hook() {
        let observations = [
            observation(Ready, Source::Hook, 1, 100),
            observation(Running, Source::Activity, 1, 9_999),
        ];
        assert_eq!(arbitrate(&observations, 1), Some(Ready));
    }

    /// 终态跨轮次吸收：进程退出后不会因为"下一轮开始了"而复活。
    #[test]
    fn a_terminal_observation_absorbs_later_turns() {
        let observations = [
            observation(Stopped, Source::Activity, 1, 100),
            observation(Running, Source::Hook, 2, 200),
        ];
        assert_eq!(arbitrate(&observations, 2), Some(Stopped));

        let observations = [
            observation(Failed, Source::Hook, 1, 100),
            observation(Running, Source::Cli, 3, 300),
        ];
        assert_eq!(arbitrate(&observations, 3), Some(Failed));
    }

    /// 审批态属于当前轮：它不需要单独计数，也不需要门。
    #[test]
    fn awaiting_approval_lives_inside_the_current_turn() {
        let observations = [
            observation(Running, Source::Hook, 2, 100),
            observation(AwaitingApproval, Source::Hook, 2, 200),
        ];
        assert_eq!(arbitrate(&observations, 2), Some(AwaitingApproval));
        // 下一轮开始时它退休（审批已被解决，否则也不会开始新一轮）。
        assert_eq!(arbitrate(&observations, 3), None);
    }

    /// 同一轮同一来源只留最新一条 —— 它改主意了，以最后一条为准。
    #[test]
    fn record_replaces_the_same_source_in_the_same_turn() {
        let mut all = Vec::new();
        record(&mut all, observation(Running, Source::Cli, 2, 100));
        record(&mut all, observation(Ready, Source::Cli, 2, 200));
        assert_eq!(all.len(), 1);
        assert_eq!(arbitrate(&all, 2), Some(Ready));
    }

    /// 旧轮次的观察**立即**失效（这是单向门可以删掉的全部理由）。
    #[test]
    fn record_drops_observations_from_older_turns() {
        let mut all = Vec::new();
        record(&mut all, observation(Ready, Source::Hook, 2, 100));
        record(&mut all, observation(Running, Source::Cli, 3, 200));
        assert_eq!(all.len(), 1, "上一轮的 hook 结论必须随轮次一起作废");
        assert_eq!(arbitrate(&all, 3), Some(Running));
        assert_eq!(arbitrate(&all, 2), None, "旧轮次已经没有观察了");
    }

    /// 列表有界：上限是来源数，不需要额外的容量保护。
    #[test]
    fn the_observation_list_is_bounded_by_the_source_count() {
        let mut all = Vec::new();
        for turn in 0..50 {
            for source in [Source::Activity, Source::Cli, Source::Hook] {
                record(
                    &mut all,
                    observation(Running, source, turn, i64::from(turn)),
                );
            }
        }
        assert_eq!(all.len(), 3);
    }

    /// 信号声称的状态（`reduce` 的"这条信号说了什么"那一半，与"信不信"分开）。
    #[test]
    fn every_signal_claims_the_documented_state() {
        assert_eq!(state_of(Signal::Created), None, "注册不是一条观察");
        assert_eq!(state_of(Signal::TurnStarted), Some(Running));
        assert_eq!(state_of(Signal::TurnFinished), Some(Ready));
        assert_eq!(state_of(Signal::ApprovalRequested), Some(AwaitingApproval));
        assert_eq!(state_of(Signal::ApprovalResolved), Some(Running));
        assert_eq!(state_of(Signal::Failed), Some(Failed));
        for signal in [Signal::Stopped, Signal::Exited, Signal::Closed] {
            assert_eq!(state_of(signal), Some(Stopped), "{signal:?}");
        }
    }

    /// 只有 rank ≥ Screen 的来源能翻轮（决定 3）。
    #[test]
    fn only_strong_sources_advance_the_turn() {
        assert_eq!(turn_after(3, Source::Activity, true), 3, "输出不翻轮");
        assert_eq!(turn_after(3, Source::Screen, true), 4);
        assert_eq!(turn_after(3, Source::Cli, true), 4);
        assert_eq!(turn_after(3, Source::Hook, true), 4);
        assert_eq!(
            turn_after(3, Source::Hook, false),
            3,
            "非 TurnStarted 不翻轮"
        );
    }

    /// 信号 → 来源的映射：调用点不能把"进程退出"说成推断，也不能把"失败"说成推断。
    #[test]
    fn the_signal_decides_the_source_for_hard_facts() {
        // 入口声明什么都无所谓：硬事实按信号定来源。
        for declared in [Source::Activity, Source::Cli, Source::Hook] {
            assert_eq!(source_of(Signal::Exited, declared), Source::Process);
            assert_eq!(source_of(Signal::Closed, declared), Source::Process);
            assert_eq!(source_of(Signal::Failed, declared), Source::Hook);
        }
        // 回合状态才由调用方声明来源。
        assert_eq!(
            source_of(Signal::TurnStarted, Source::Activity),
            Source::Activity
        );
        assert_eq!(source_of(Signal::TurnFinished, Source::Cli), Source::Cli);
    }

    /// 只有 `TurnStarted` 开新一轮。
    #[test]
    fn only_turn_started_starts_a_turn() {
        assert!(starts_turn(Signal::TurnStarted));
        for signal in [
            Signal::TurnFinished,
            Signal::ApprovalRequested,
            Signal::ApprovalResolved,
            Signal::Failed,
            Signal::Exited,
            Signal::Closed,
            Signal::Created,
        ] {
            assert!(!starts_turn(signal), "{signal:?} 不该开新一轮");
        }
    }

    /// 仲裁与输入顺序无关：交换任意两条同类观察，结论不变。
    #[test]
    fn arbitration_is_order_independent() {
        let forward = [
            observation(Running, Source::Activity, 1, 100),
            observation(Ready, Source::Hook, 1, 50),
            observation(Running, Source::Cli, 1, 150),
        ];
        let mut backward = forward;
        backward.reverse();
        assert_eq!(arbitrate(&forward, 1), arbitrate(&backward, 1));
    }

    // ── 多 tab 聚合（行级状态投影）────────────────────────────────────────

    /// 空集没有证据：调用方按 `Unverified` 处理，本函数返回 `None` 不猜。
    #[test]
    fn aggregate_states_returns_none_for_empty_input() {
        assert_eq!(aggregate_states([]), None);
        assert_eq!(aggregate_states(Vec::<SessionState>::new()), None);
    }

    /// 优先级矩阵：`AwaitingApproval > Running > Failed > Ready > Unverified > Stopped`。
    ///
    /// 对全部两两组合（两个输入顺序）断言「高者胜」，并逐项钉住顺序本身。
    #[test]
    fn aggregate_states_priority_matrix_is_total_and_order_independent() {
        use SessionState::{AwaitingApproval, Unverified};
        let ordered = [
            Stopped,
            Unverified,
            Ready,
            Failed,
            Running,
            AwaitingApproval,
        ];
        for (lower_index, lower) in ordered.iter().enumerate() {
            for higher in &ordered[lower_index + 1..] {
                assert_eq!(
                    aggregate_states([*lower, *higher]),
                    Some(*higher),
                    "{higher:?} 必须优先于 {lower:?}"
                );
                assert_eq!(
                    aggregate_states([*higher, *lower]),
                    Some(*higher),
                    "聚合与输入顺序无关：{higher:?} 必须优先于 {lower:?}"
                );
            }
        }
    }

    /// 单元素 / 全同值的聚合保持原状态（尤其全 `Failed` 保留失败语义，全 `Stopped` 才 `Stopped`）。
    #[test]
    fn aggregate_states_preserves_single_and_uniform_terminal_sets() {
        use SessionState::{AwaitingApproval, Unverified};
        for state in [
            Stopped,
            Unverified,
            Ready,
            Failed,
            Running,
            AwaitingApproval,
        ] {
            assert_eq!(aggregate_states([state]), Some(state), "{state:?}");
            assert_eq!(
                aggregate_states([state, state, state]),
                Some(state),
                "{state:?}"
            );
        }
        assert_eq!(aggregate_states([Failed, Failed]), Some(Failed));
        assert_eq!(aggregate_states([Stopped, Stopped]), Some(Stopped));
    }

    /// 代表三元组：非终态胜过终态；审批态最优先；`Failed` 胜过 `Stopped`。
    #[test]
    fn aggregate_states_representative_triples() {
        use SessionState::{AwaitingApproval, Unverified};
        assert_eq!(
            aggregate_states([Stopped, Failed, Running]),
            Some(Running),
            "混有非终态时非终态胜出"
        );
        assert_eq!(
            aggregate_states([Unverified, Ready, Stopped]),
            Some(Ready),
            "Ready 优先于 Unverified"
        );
        assert_eq!(
            aggregate_states([Ready, Failed, AwaitingApproval]),
            Some(AwaitingApproval),
            "审批态最优先"
        );
        assert_eq!(
            aggregate_states([Failed, Stopped]),
            Some(Failed),
            "混合终态保留 Failed"
        );
        assert_eq!(
            aggregate_states([Stopped, Unverified]),
            Some(Unverified),
            "Stopped 最低秩"
        );
    }
}
