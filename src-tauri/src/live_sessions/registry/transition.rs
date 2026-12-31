//! 状态转移的**纯规则核心**：不碰锁，只按证据推进条目（行级与 tab 共用）。

use super::core::now_utc;
use crate::live_sessions::entry::{SessionEntry, SessionState};
use crate::live_sessions::evidence::{self, EvidenceCursor, Observation, Source};
use crate::live_sessions::log_id;
use crate::live_sessions::state::Signal;

/// 用户提交了输入：置可见性，并**开启新一轮但不产生观察**。
///
/// # 为什么不是"记一条 Running"
///
/// 那是旧实现的形状（`state = Running` + 清权威门），而它在新模型里有结构性后果：
/// 一条 rank 高于 `Activity` 的 `Running` 观察**没有任何东西能推翻它**（纯 PTY 没有
/// hook，输出推断 rank 更低）。于是没装 hook 的会话会永久显示"运行中" —— 正是本任务
/// 要消灭的那类谎言。
///
/// 正确语义：用户按了 Enter，**这一轮刚开始，我们还什么都不知道**。所以只翻轮、清掉
/// 上一轮的事实，状态交给随后到达的证据（PTY 的回显 / hook 的 `turn_started`）。
pub(super) fn mark_entry_user_activity(entry: &mut SessionEntry) -> bool {
    let mut changed = false;
    if !entry.has_user_input {
        entry.has_user_input = true;
        changed = true;
    }
    // tabs 模式下状态只认 tab 事件；行级轮次 / 观察 / 状态冻结，只置位可见性。
    if entry.has_tabs() {
        return changed;
    }
    // 只翻轮：上一轮的 hook / CLI 结论立即失效，而**不**替用户宣称"正在运行"。
    entry.turn = entry.turn.saturating_add(1);
    entry.observations.clear();
    // 观察清空之后必须**重新仲裁**：`state` 恒等于 `arbitrate(observations, turn)`，
    // 否则它就停在上一轮的结论上，而撤诉只会在"有 Activity 观察可删"时生效 ——
    // 于是纯 shell 打完一条命令后永久停在「运行中」（2026-11-30 真机反馈的根因）。
    let next = arbitrated_state(&entry.observations, entry.turn);
    if next != entry.state {
        entry.state = next;
        // 这是一次真实的可见变化（运行中 → 未知），所以算 `changed`；
        // 纯翻轮本身不算（轮次既不持久化也不上 wire）。
        changed = true;
    }
    changed
}

/// 应用一条状态信号并返回 `(是否变化, 是否写穿)`。
///
/// # 唯一判定点
///
/// 一条信号进来，只做两步：**记一条观察**，然后**问仲裁**。状态不再有第二条写入路径。
///
/// # 幂等不变量：重复的相同结论不得推进轮次
///
/// 生产者契约是「只有发生了一次转变才配翻轮」（`live-sessions-state.md`「边沿 vs 电平」）。
/// 这条契约不能只靠调用方自觉：采样型来源（前台进程组探测、将来的屏幕推断）天然是**电平**，
/// 它每 100ms 重发同一个答案。若重发能翻轮，`record` 的 `retain(turn >= new)` 会把 hook
/// 刚写下的 `{Ready, Hook, turn=N}` 每 100ms 抹掉一次 —— rank 4 > 3 只在**同一轮**内成立，
/// 跨轮比较根本不发生。所以「同来源 + 同轮 + 同结论」必须折叠成一次刷新。
///
/// 顺序不可交换：
///
/// 1. `evidence_state_of` 的噪声判据（无待审批时的 `ApprovalResolved`）必须在幂等判定**之前** ——
///    否则一条噪声会被当成「同结论」而刷新 `at`；
/// 2. `turn_after` 必须在 `record` 之前，否则 `TurnStarted` 会把观察记在上一轮、
///    然后立刻被自己的翻轮裁掉。
pub(super) fn apply_transition(
    entry: &mut SessionEntry,
    session_id: &str,
    signal: Signal,
    declared: Source,
) -> (bool, bool) {
    let outcome = advance_evidence(
        EvidenceCursor::new(&mut entry.state, &mut entry.observations, &mut entry.turn),
        signal,
        declared,
    );
    if !outcome.changed {
        return (false, false);
    }
    // 「这条会话为什么是这个状态」必须能直接从日志回答：说的人是谁（`source`）、
    // 说了什么（`signal`）、在第几轮、从什么变成什么。没有这一行时，真机排查只能
    // 靠猜 —— 而本域的历史缺陷恰恰都是「状态停在旧结论上」，猜不出成因。
    log::info!(
        "[live_sessions] {} {:?} → {:?} ({:?} {signal:?}, turn {})",
        log_id::short(session_id),
        outcome.previous,
        outcome.next,
        outcome.source,
        outcome.turn
    );
    entry.updated_at = now_utc();
    if outcome.turn_finished {
        entry.turn_count = entry.turn_count.saturating_add(1);
    }
    // 本函数**只管状态**，而状态列没有真正的读者：启动恢复把每一行都投影成
    // `Stopped`（`cursor::into_entry`），`status` 只服务于兼容旧 chat 语义。
    // 因此只有「顺带记录了别的事实」的转移值得落盘 —— `turn_count`
    // （`TurnFinished` 累计）与终态。
    //
    // 中间态（Running / AwaitingApproval）**不写**：这条路径的高频调用方是
    // chat 的 16ms 合帧 emit 与 PTY 活动 tick，每次转移同步写一次 SQLite 就是
    // 把阻塞调用压在异步执行器 / reader 线程上（红线 3 取向）。标题 / 可见性 /
    // 原生 id 的落盘不在这里，走 report 家族（那边一次变化的收益是永久的）。
    (true, outcome.turn_finished || outcome.next.is_terminal())
}

/// 仲裁结果的统一兜底：无可用观察 ⇒ `Unverified`（「不知道」，不沿用旧结论也不伪造 `Ready`）。
pub(super) fn arbitrated_state(observations: &[Observation], turn: u32) -> SessionState {
    evidence::arbitrate(observations, turn).unwrap_or(SessionState::Unverified)
}

/// 这条信号在当前状态下**声称**什么（`None` = 不产生观察）。
///
/// 唯一看当前状态的规则：`ApprovalResolved` 在没有待审批时是噪声（用户误点 / 迟到回执），
/// 不得把空闲会话推进到 `Running`。其余全部是 `evidence::state_of` 的纯映射。
fn evidence_state_of(state: SessionState, signal: Signal) -> Option<SessionState> {
    if matches!(signal, Signal::ApprovalResolved) && state != SessionState::AwaitingApproval {
        return None;
    }
    evidence::state_of(signal)
}

/// 一条证据推进的完整结论（单会话行与 tab 共用同一套规则；唯一判定核心）。
pub(super) struct TransitionOutcome {
    /// 仲裁结论是否真的改变了状态。
    pub(super) changed: bool,
    /// 信号是否是 `TurnFinished`（`changed` 为真时调用方据此累计 `turn_count`）。
    pub(super) turn_finished: bool,
    previous: SessionState,
    next: SessionState,
    turn: u32,
    source: Source,
}

/// 共享证据推进核心：终态吸收 → 噪声判据 → 幂等重复判定 → 翻轮 → 记录 → 仲裁。
///
/// 状态坐标由调用方以 [`EvidenceCursor`] 传入：单会话行用 `SessionEntry` 的行级坐标，
/// tab 用 [`TabState`] 的坐标。规则只此一份，两个形态不复制策略。
pub(super) fn advance_evidence(
    cursor: EvidenceCursor<'_>,
    signal: Signal,
    declared: Source,
) -> TransitionOutcome {
    let EvidenceCursor {
        state,
        observations,
        turn,
    } = cursor;

    let previous = *state;
    let source = evidence::source_of(signal, declared);
    // 终态吸收（跨轮次）：进程已经不在了，再多的迟到信号都不能复活它。
    // 它必须在记观察之前 —— 否则一条 `Stopped` 观察会被后来的输出翻供。
    if previous.is_terminal() {
        return TransitionOutcome {
            changed: false,
            turn_finished: false,
            previous,
            next: previous,
            turn: *turn,
            source,
        };
    }
    let Some(claimed) = evidence_state_of(previous, signal) else {
        return TransitionOutcome {
            changed: false,
            turn_finished: false,
            previous,
            next: previous,
            turn: *turn,
            source,
        };
    };
    // 同一来源在本轮已经持有相同结论 ⇒ 这条信号不携带新信息（电平的重复采样）。
    let repeated = observations.iter().any(|observation| {
        observation.turn == *turn && observation.source == source && observation.state == claimed
    });
    // 顺序不可交换：`turn_after` 必须在 `record` 之前，否则 `TurnStarted` 会把观察记在
    // 上一轮、然后立刻被自己的翻轮裁掉。
    *turn = evidence::turn_after(*turn, source, evidence::starts_turn(signal) && !repeated);
    evidence::record(
        observations,
        Observation {
            state: claimed,
            source,
            turn: *turn,
            at: now_utc().timestamp_millis(),
        },
    );

    // 没有观察 ⇒ **不知道**。`state` 不能当兜底：它是"上一次的结论"，而轮次可能已经
    // 翻过 —— 拿旧结论充数正是这个任务要消灭的推断。
    let next = arbitrated_state(observations, *turn);
    let changed = next != previous;
    if changed {
        *state = next;
    }
    TransitionOutcome {
        changed,
        turn_finished: matches!(signal, Signal::TurnFinished),
        previous,
        next,
        turn: *turn,
        source,
    }
}

/// 行是否已经结束（PTY 退出 / 会话关闭；或单会话行已落终态）。
///
/// 与 `entry.state.is_terminal()` 分开：tab 聚合可能因单个 tab `Failed` 而呈现终态，
/// 但那不是「这一行结束」—— 后续 tab 事件仍可路由并把聚合改回非终态。
pub(super) fn line_has_ended(entry: &SessionEntry) -> bool {
    entry.line_ended || (!entry.has_tabs() && entry.state.is_terminal())
}
