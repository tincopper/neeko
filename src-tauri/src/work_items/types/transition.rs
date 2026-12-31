//! 阶段流转的边与驱动者。

use serde::{Deserialize, Serialize};

/// 一条边的**驱动者**：谁能让这次流转发生。
///
/// 状态机的全部「自动 vs 人工」判据只有这一处。把「哪些阶段要人确认」写成阶段名匹配
/// （`stage == "Review"`）会让自定义阶段轨立刻失效 —— 所以语义必须作为数据下发。
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum StageDriver {
    /// 只有人显式操作能走这条边（groom / 确认 / 回退）。
    Manual,
    /// 执行开始（一条 `WorkItemRun` 落库）自动走。
    RunStarted,
    /// 执行结束（run 快照进终态）自动走。
    RunSettled,
}

impl StageDriver {
    /// 落库 / 上线文本（唯一来源）。
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Manual => "manual",
            Self::RunStarted => "run_started",
            Self::RunSettled => "run_settled",
        }
    }
}

/// 一条**可执行**的阶段流转（`from` → `to`）。
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StageTransition {
    /// 起点 stage（与 [`StagePlan::stages`] 逐字相等）。
    pub from: String,
    /// 终点 stage。
    pub to: String,
    /// 谁驱动这条边（见 [`StageDriver`]）。
    pub driver: StageDriver,
}
