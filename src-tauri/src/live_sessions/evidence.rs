//! 会话状态的**证据与仲裁**（纯函数，无 IO、无锁、无时钟）。
//!
//! # 为什么需要这一层
//!
//! 状态的来源有四条，质量差一个量级：
//!
//! | 来源 | 事实强度 | 覆盖面 |
//! | --- | --- | --- |
//! | [`Source::Hook`] | CLI 显式事件（`turn_completed` / 审批 / 失败） | 8 个受支持 CLI，需用户装 hook |
//! | [`Source::Osc`] | CLI 在字节流里的结构化自报（`ESC]7501;state=working`） | 今天只有 `codex` |
//! | [`Source::Screen`] | 屏幕形状（herdr 那一类规则） | **尚未实现**，且只允许用于纯 PTY |
//! | [`Source::Activity`] | 输出活动 —— 只能说明「刚刚有东西在动」 | 所有 PTY |
//!
//! 四条都要能说话，就必须有一个地方回答「现在该信谁」。今天的答案是散在四处的：
//! `state::reduce` 的转移表、`wiring::pty` 的 1500ms 静默推断、`Registry::apply_activity`
//! 的特例分支，以及 `awaiting_user_activity` 那个**永不复位**的布尔。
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
//! - **不认识 `Signal`**：信号是"发生了什么"，观察是"据此我们相信什么"。映射在接线层。
//! - **不产生 `Unverified`**：返回 `None` 表示"没有可用的证据"，由调用方决定怎么显示
//!   （S5 会把 `None` 映射成显式的 `SessionState::Unverified`）。这样本模块可以先落地、
//!   不接线，生产行为零变化。

use crate::live_sessions::entry::SessionState;

/// 一条状态观察的**来源**。
///
/// 顺序即优先级（见 [`Source::rank`]）：`Hook > Osc > Screen > Activity`。
/// 新增一种来源 = 加一个 variant + 一处 rank + 一条顺序用例，**不改 [`arbitrate`]**。
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum Source {
    /// 输出活动推断。**只能说明「刚刚有东西在动」**，不能说明一轮结束了。
    Activity,
    /// 屏幕形状规则（尚未实现）。只允许用于纯 PTY，且不得宣告"这一轮结束了"。
    Screen,
    /// CLI 在字节流里的结构化自报。
    Osc,
    /// CLI hook 显式上报。最强的事实。
    Hook,
}

impl Source {
    /// 优先级（大者胜）。`Ord` 派生自变体顺序，但显式给一个 rank 是为了让
    /// "顺序变了"这件事在代码里可见、在用例里可断言 —— 派生序只是巧合的载体。
    #[must_use]
    pub const fn rank(self) -> u8 {
        match self {
            Self::Activity => 1,
            Self::Screen => 2,
            Self::Osc => 3,
            Self::Hook => 4,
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
        let ordered = [Source::Activity, Source::Screen, Source::Osc, Source::Hook];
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
            observation(Running, Source::Osc, 1, 100),
            observation(Ready, Source::Osc, 1, 200),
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
            observation(Running, Source::Osc, 3, 300),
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

    /// 仲裁与输入顺序无关：交换任意两条同类观察，结论不变。
    #[test]
    fn arbitration_is_order_independent() {
        let forward = [
            observation(Running, Source::Activity, 1, 100),
            observation(Ready, Source::Hook, 1, 50),
            observation(Running, Source::Osc, 1, 150),
        ];
        let mut backward = forward;
        backward.reverse();
        assert_eq!(arbitrate(&forward, 1), arbitrate(&backward, 1));
    }
}
