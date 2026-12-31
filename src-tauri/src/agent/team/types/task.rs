//! 任务板、任务状态与产物引用。

use serde::{Deserialize, Serialize};

use super::team::Workspace;

/// 任务的**唯一寻址形式**：`(team_id, id)`。
///
/// 单独一个 `id` 在全仓**不再是任务的标识符** —— `t1` 在每个队都存在（每个队从 `t1`
/// 开始编号）。把这个事实做成一个类型，而不是让每个调用点自己拼两个字符串：拼错了
/// （少传 / 传错队）的症状是「静默读到别队的任务」，比任何报错都难查（红线 12 的同一
/// 条纪律：身份不从字符串拼）。
///
/// # 两个入口分别怎么拿到 `team_id`（语义分界，不要互相借用）
///
/// | 入口 | 线上形状 | `team_id` 从哪来 |
/// | --- | --- | --- |
/// | MCP 工具（`task_claim` / `task_update` / `task_list` / `team_wait` …） | 仍然只有 `task_id` | `principal.team_id`（既有的 [`crate::agent::team::mcp`] `task_of_team` 是唯一的构造点） |
/// | 本地 IPC（面板） | `team_task_detail(team_id, task_id)` | 调用方显式给（本地入口没有 principal，两个参数都必填） |
///
/// MCP 侧不让模型自己传 `team_id` 是刻意的：token 已经声明了它是哪个队，再让它传一个
/// 队 id 就等于给它一个伪造（或写错）的机会。
///
/// [`TeamTask::key`] 是**从任务行回到它的键**的唯一方式（不要在外层重复拼）。
#[derive(Clone, Debug, PartialEq, Eq, Hash, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskRef {
    /// 所属团队 id。
    pub team_id: String,
    /// 队内任务 id（形如 `t{seq}`）。
    pub id: String,
}

impl TaskRef {
    /// 拼一个寻址键。取 `impl Into<String>` 是为了让 `&str` / `String` 调用点都能直写。
    #[must_use]
    pub fn new(team_id: impl Into<String>, id: impl Into<String>) -> Self {
        Self {
            team_id: team_id.into(),
            id: id.into(),
        }
    }
}

/// `{team_id}/{id}` —— **只给错误信息与日志用**。
///
/// 它不是第二个序列化口径（线上是 `{teamId, id}` 对象），所以没有 `Deserialize`：
/// 让人用字符串解析回 `TaskRef` 就是重新引入「拼字符串找身份」的老毛病（红线 12）。
impl std::fmt::Display for TaskRef {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}/{}", self.team_id, self.id)
    }
}

/// 任务板上的一个任务。
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TeamTask {
    /// 任务 id，形如 `t{seq}`。
    pub id: String,
    /// 所属团队。
    pub team_id: String,
    /// 标题（板上一行显示）。
    pub title: String,
    /// 派活正文（可为较长 prompt）。
    pub body: String,
    /// 任务状态。
    pub state: TeamTaskState,
    /// 持有者 member id；`claimed` / `in_progress` 时**有且只有一个**（不变量 1）。
    ///
    /// 这是**执行事实**（谁在做）；「谁该做」是 [`Self::assignee`]。两者刻意分成两列。
    pub owner: Option<String>,
    /// 被指派的成员 id（`name@team_id`，与 `team_send.to` 同一种寻址）。
    ///
    /// 这是**计划事实**（谁该做），`owner` 是执行事实（谁在做）。它**不改变状态**：
    /// 指派后任务仍是 `pending`、`owner` 仍为空、不起租约 —— 自动落成 `claimed` 会让
    /// 排队中的任务被租约回收器当成「没有进程在跑」而回收掉 owner（design §1）。
    ///
    /// `None` = 未指派（也包括 v24 之前建的老行），此时任何本队成员都能认领。
    pub assignee: Option<String>,
    /// 任务的工作区。`state != Pending` 后**不可变**（不变量 5）。
    pub workspace: Workspace,
    /// 依赖的任务 id；未全部 `done` 时不可 claim（不变量 3）。
    pub depends_on: Vec<String>,
    /// 起租时间（epoch 毫秒）；`lease_expired` 的输入。
    pub claimed_at: Option<i64>,
    /// 租约时长（秒），默认 1800，可按任务覆盖。
    pub lease_ttl: i64,
    /// 结果摘要，**硬上限 4 KiB**（红线 4）。落库时由 `store::upsert_task` 截断。
    pub summary: Option<String>,
    /// 摘要是否被截断 —— 截断后 UI 必须能区分「短」和「被砍」。
    ///
    /// design §2 的 `TeamTask` 没有这个字段，但 §7.3 明写「`summary` 硬上限 4KB
    /// （`store` 层截断 + **记 `truncated`**）」—— 没有字段就无处可记。
    #[serde(default)]
    pub summary_truncated: bool,
    /// 产物**引用**（路径 / commit / PR），不是内容。
    pub artifacts: Vec<Artifact>,
    /// 被回收次数，用于板上标「反复失败」（不变量 4 的输入）。
    pub reclaim_count: u32,
}

impl TeamTask {
    /// 这个任务的**唯一寻址形式**（`team_id` + `id`）。
    ///
    /// 内存镜像与库都以它为键：单独一个 `id` 只在队内唯一（每个队的板都从 `t1` 开始），
    /// 拿 `id` 去查必然存在「读到别队的 `t1`」这个可能。
    #[must_use]
    pub fn key(&self) -> TaskRef {
        TaskRef::new(self.team_id.clone(), self.id.clone())
    }
}

/// 产物引用 —— 只存定位信息，绝不存内容（design §2、红线 4）。
///
/// design §2 用了 `Vec<Artifact>` 但没给 `Artifact` 定义；这里取最小闭集：
/// 进程内能验证、UI 能点开的三种引用。
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Artifact {
    /// 引用类别。
    pub kind: ArtifactKind,
    /// 引用值（路径 / commit sha / PR 号）。
    pub value: String,
}

/// 产物引用的类别。
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ArtifactKind {
    /// 文件系统中的路径（相对团队根或绝对路径）。
    Path,
    /// git commit sha。
    Commit,
    /// PR / MR 编号或 URL。
    PullRequest,
}

/// 任务状态。**`done` 的唯一权威是这张板**，不是成员状态（design §6 硬规则 3）。
///
/// 注意与 [`super::MemberState`] 的区别：`InProgress` 只存在于任务侧（成员侧叫
/// `Running`）；`Blocked` / `Proposed` 也只存在于任务侧。
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TeamTaskState {
    /// 待认领。
    Pending,
    /// 刚被认领（起租约），首轮 TurnStart 后才进 `InProgress`。
    Claimed,
    /// 执行中。
    InProgress,
    /// 等审批（审批门的家，design §6.1）。
    AwaitingApproval,
    /// 显式声明完成（L2）。
    Done,
    /// 显式声明失败，或队长判定失败。
    Failed,
    /// 反复回收次数超限，被冻结（不变量 4）。
    Blocked,
    /// 成员提出的任务，等队长 accept。
    Proposed,
}

impl TeamTaskState {
    /// 在飞的任务态（租约判据）。
    #[must_use]
    pub const fn is_active(self) -> bool {
        matches!(
            self,
            Self::Claimed | Self::InProgress | Self::AwaitingApproval
        )
    }

    /// 终态：不再续租、不再重试。
    #[must_use]
    pub const fn is_terminal(self) -> bool {
        matches!(self, Self::Done | Self::Failed | Self::Blocked)
    }
}

/// 「看到回合结束了，但没看到 `task_update(done)`」的标记（design §6 硬规则 2）。
///
/// 只有 [`DoneVerification::Verified`] 代表 L2 显式声明到位；团队面板必须能区分二者
/// （徽标 + tooltip）。
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DoneVerification {
    /// 有 L2 显式声明（任务 `state == done`）背书。
    Verified,
    /// 只有 L1 回合信号，任务仍是进行中 —— 「空闲 ⚠ 未声明」（AC2）。
    Unverified,
}
