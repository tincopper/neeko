//! 执行记录、指针、快照与执行相关枚举。

use anyhow::{bail, Result};
use serde::{Deserialize, Serialize};

/// 执行记录快照文案的**字符**上限（design §4.6：执行区一行一条摘要，`label` ≤ 120 字符）。
pub const RUN_LABEL_MAX_CHARS: usize = 120;

/// 执行档位（design §3.4 的 `ExecutionMode`）。
///
/// 本期只有 `Single` 有写入方；`Team` / `Flow` 的**列**先存在，是因为指针 + 快照的形状
/// 与档位无关，而「加一列」要一次迁移、「枚举加一个变体」不要。
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RunMode {
    /// 一个 agent 会话干完（成本最低）。
    Single,
    /// 交给团队：队长经 MCP 拆活、成员认领。
    Team,
    /// 用户预先编排的固定流程（本期无引擎）。
    Flow,
}

impl RunMode {
    /// 落库 / 上线文本（唯一来源）。
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Single => "single",
            Self::Team => "team",
            Self::Flow => "flow",
        }
    }
}

impl TryFrom<&str> for RunMode {
    type Error = anyhow::Error;

    fn try_from(text: &str) -> Result<Self, Self::Error> {
        match text {
            "single" => Ok(Self::Single),
            "team" => Ok(Self::Team),
            "flow" => Ok(Self::Flow),
            other => bail!("unknown run mode `{other}`, expected one of single | team | flow"),
        }
    }
}

/// 指针指向哪个执行域（design §3.4 的 `ref.kind`）。
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RunRefKind {
    /// agent 会话（`id` = sessionId）。
    Session,
    /// 团队（`id` = teamId，`sub` = 队内 taskId）。
    Team,
    /// 固定流程的一次运行（`id` = flowRunId）。
    Flow,
}

impl RunRefKind {
    /// 落库 / 上线文本（唯一来源）。
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Session => "session",
            Self::Team => "team",
            Self::Flow => "flow",
        }
    }
}

impl TryFrom<&str> for RunRefKind {
    type Error = anyhow::Error;

    fn try_from(text: &str) -> Result<Self, Self::Error> {
        match text {
            "session" => Ok(Self::Session),
            "team" => Ok(Self::Team),
            "flow" => Ok(Self::Flow),
            other => bail!("unknown run ref kind `{other}`, expected one of session | team | flow"),
        }
    }
}

/// 快照里的执行状态（design §3.4）。
///
/// **这是缓存，不是判定**：任何「做完了没有」的问题回执行域查；`Unknown` 是合法状态
/// —— 团队被删掉时不得假装 `Failed`（`10-30` 不变量 2）。
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RunState {
    /// 已排队，尚未开始。
    Queued,
    /// 执行中。
    Running,
    /// 等审批 / 等输入。
    Awaiting,
    /// 执行域声明完成。
    Done,
    /// 执行域声明失败。
    Failed,
    /// 执行域已不可查（团队被删、会话丢失）。
    Unknown,
}

impl RunState {
    /// 落库 / 上线文本（唯一来源）。
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Queued => "queued",
            Self::Running => "running",
            Self::Awaiting => "awaiting",
            Self::Done => "done",
            Self::Failed => "failed",
            Self::Unknown => "unknown",
        }
    }
}

impl TryFrom<&str> for RunState {
    type Error = anyhow::Error;

    fn try_from(text: &str) -> Result<Self, Self::Error> {
        match text {
            "queued" => Ok(Self::Queued),
            "running" => Ok(Self::Running),
            "awaiting" => Ok(Self::Awaiting),
            "done" => Ok(Self::Done),
            "failed" => Ok(Self::Failed),
            "unknown" => Ok(Self::Unknown),
            other => bail!(
                "unknown run state `{other}`, expected one of \
                 queued | running | awaiting | done | failed | unknown"
            ),
        }
    }
}

/// 一次执行（`work_item_run` 行）：**WorkItem 是意图，Run 是执行**。
///
/// 只存「指针 + 轻量快照」：真相源在执行域，本行不得承载成员 / 团队任务明细
/// （design §3.4 的三方案对比，红线 4）。
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkItemRun {
    /// 执行记录 id，形如 `run_<uuid v4>`。
    pub id: String,
    /// 派生它的工作项。
    pub work_item_id: String,
    /// 执行档位。
    pub mode: RunMode,
    /// 指针：真相源在执行域，本字段只用于跳转与反查。
    ///
    /// Rust 侧叫 `run_ref`（`ref` 是关键字），线上键仍是 `ref` —— design §3.4 与前端
    /// 都按 `ref` 读，改键名等于改 IPC 契约。
    #[serde(rename = "ref")]
    pub run_ref: RunRef,
    /// 只读快照：离线渲染与列表徽标用，**永远不参与判定**。
    pub snapshot: RunSnapshot,
    /// 记录时间（epoch 毫秒）。
    pub created_at: i64,
}

/// 执行域里的指针（`{ kind, id, sub }`）。
///
/// 三个字段而不是三个变体：`session` / `team` / `flow` 的差别只有「去哪查」，而三种
/// 变体各自带一个必填 id 会让每一次「跳转」都要重新匹配一遍。
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RunRef {
    /// 指向哪个域。
    pub kind: RunRefKind,
    /// 该域里的标识（sessionId / teamId / flowRunId）。
    pub id: String,
    /// 域内二级标识（团队的 `taskId` 等），可空。
    pub sub: Option<String>,
}

/// 执行状态快照（design §3.4）。
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RunSnapshot {
    /// 抓取时的状态。
    pub state: RunState,
    /// 原域文案（如「空闲 ⚠ 未声明」），≤ [`RUN_LABEL_MAX_CHARS`] 字符。
    pub label: String,
    /// 抓取时间（epoch 毫秒）：UI 拿它算陈旧度。
    pub captured_at: i64,
}

/// 把快照文案压到 [`RUN_LABEL_MAX_CHARS`] 个**字符**。
///
/// 按字符而不是字节切：`label` 是给人看的原文（「空闲 ⚠ 未声明」），按字节切会把多字节
/// 字符拦腰截断，写进库的就不是合法文本了。
///
/// 不加省略号：这是**载荷上界**（红线 4），视觉省略归 UI。在存量数据里塞一个由后端决定
/// 的省略号，会让「原文长度」在两侧口径不同。
#[must_use]
pub fn truncate_label(label: &str) -> String {
    label.chars().take(RUN_LABEL_MAX_CHARS).collect()
}

/// `record_run` 的输入（一次执行落库）。
///
/// 本期**没有**对应命令：写入方是 `run-single`（design §8.1 的 MVP 第三项），它在本域
/// 之外。先把形状定下来，是因为 `work_item_run` 的读取面（列表徽标、跳转）已经上线，
/// 没有写入方的读模型只能靠手工插库验证。
#[derive(Clone, Debug)]
pub struct NewRun {
    /// 派生它的工作项（不存在则 `NotFound`）。
    pub work_item_id: String,
    /// 执行档位。
    pub mode: RunMode,
    /// 执行域指针。
    pub run_ref: RunRef,
    /// 抓取到的状态。
    pub state: RunState,
    /// 原域文案（超长会被截到 [`RUN_LABEL_MAX_CHARS`]）。
    pub label: String,
}
