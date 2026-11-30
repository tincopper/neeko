//! 状态信号的定义（`Signal`）。
//!
//! # 这里没有状态机
//!
//! 2026-11-30 之前，本模块还持有一张 45 行的转移表（`reduce(state, signal)`）。它和
//! `evidence::arbitrate` 是**两套并存的状态模型** —— 一处按"当前是什么"推下一步，
//! 一处按"谁说得对"仲裁。两套都活着的时候，文档按理想写、代码按能跑写（prd 的
//! 「词表与文档已经互相矛盾」就是它）。
//!
//! 现在判定只有一个入口：`evidence::arbitrate`。信号本身只贡献两件事 ——
//! **声称什么状态**（`evidence::state_of`）与**是不是一轮的开头**（`starts_turn`）。
//!
//! 两条硬规则没有消失，只是换了位置：
//!
//! 1. **终止态吸收一切迟到信号**（pi 实测：`Error` 之后还会来 `TurnEnd` —— 把
//!    `Failed` 改写回 `Ready` 会让「点停止后仍显示运行中」的形态复活）
//!    → `registry::apply_transition` 在记观察之前短路 + `arbitrate` 的跨轮吸收。
//! 2. **`Ready + ApprovalResolved` 是噪声**（用户误点 / 迟到回执），不得把空闲会话
//!    推进到 `Running` → `registry::evidence_state_of`。

/// 状态信号（唯一写者的输入）。
///
/// 生产者只有两个：chat 事件流（`wiring::chat::signal_of`）与 terminal 生命周期
/// （`wiring::pty`）。视图层没有构造信号的位置。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Signal {
    /// 会话已建立（chat：`SessionStart` / `ContextInit`）。
    Created,
    /// 一轮开始（`TurnStart`）。
    TurnStarted,
    /// 一轮结束（`TurnEnd`）。
    TurnFinished,
    /// 请求用户审批（`RequestApproval`）。
    ApprovalRequested,
    /// 审批已解决（`UserInput` / 前端回执）。
    ApprovalResolved,
    /// 失败（`Error`；terminal 非零退出码）。
    Failed,
    /// 被停止（用户点停止 / 会话被关闭）。
    Stopped,
    /// 进程退出（terminal child 退出码 0 / 无退出码；chat `SessionDone`）。
    Exited,
    /// 会话关闭（视图侧注销前的最后一跳）。
    Closed,
}
