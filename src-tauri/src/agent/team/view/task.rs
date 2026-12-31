//! 任务卡片 / 详情 / 步骤轨迹：列视图转换与审计事件投影。

use crate::agent::team::manager::TeamManager;
use crate::agent::team::types::{Artifact, TaskRef, TeamTask, TeamTaskState, Workspace};
use crate::common::error::AppError;

/// 任务板上的一行（**不含 [`TeamTask::body`]**，见模块文档）。
#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskCard {
    /// 任务 id —— **只在 [`Self::team_id`] 之内唯一**。
    ///
    /// 两列必须一起传：`t1` 在每个队都有，只拿 `id` 去请求详情会让后端无从判断
    /// 用户点的是哪个队的 `t1`（[`TaskRef`] 就是那个配对）。
    pub id: String,
    /// 所属团队 —— 面板拿一张卡片就能凑出 `team_task_detail(team_id, task_id)` 的两个参数，
    /// 不必去猜它的父级（猜错 = 静默看到别队的任务）。
    pub team_id: String,
    /// 标题。
    pub title: String,
    /// 任务状态。
    pub state: TeamTaskState,
    /// 持有者成员 id。
    pub owner: Option<String>,
    /// 被指派的成员 id（**计划事实**：谁该做；`owner` 是执行事实：谁在做）。（v24）
    ///
    /// `None` = 未指派（包括 v24 之前建的老行）。卡片与分配图的副标题取
    /// `assignee ?? owner`：既没有指派也没有认领时才是「未指派」。
    pub assignee: Option<String>,
    /// 工作区。
    pub workspace: Workspace,
    /// 依赖的任务 id。
    pub depends_on: Vec<String>,
    /// 起租时间（epoch 毫秒）。
    pub claimed_at: Option<i64>,
    /// 租约时长（秒）。
    pub lease_ttl: i64,
    /// 结果摘要（落库时已硬截到 4 KiB）。
    pub summary: Option<String>,
    /// 摘要是否被截断。
    pub summary_truncated: bool,
    /// 产物引用（只存定位信息）。
    pub artifacts: Vec<Artifact>,
    /// 被回收次数。
    pub reclaim_count: u32,
}

impl TaskCard {
    /// 从完整任务行取列视图。**唯一**的转换点（第二个转换点 = 第二个「哪些字段进列」的答案）。
    #[must_use]
    pub fn from_task(task: &TeamTask) -> Self {
        Self {
            id: task.id.clone(),
            team_id: task.team_id.clone(),
            title: task.title.clone(),
            state: task.state,
            owner: task.owner.clone(),
            assignee: task.assignee.clone(),
            workspace: task.workspace.clone(),
            depends_on: task.depends_on.clone(),
            claimed_at: task.claimed_at,
            lease_ttl: task.lease_ttl,
            summary: task.summary.clone(),
            summary_truncated: task.summary_truncated,
            artifacts: task.artifacts.clone(),
            reclaim_count: task.reclaim_count,
        }
    }
}

/// 一个任务的详情（`team_task_detail`）：列视图 + 派活正文。
///
/// `body` 只在**点开**时才拉（design §7.3 的同一条原则：成员 transcript 也不默认上行）。
#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskDetail {
    /// 列视图的同一份字段（`flatten` 到线上是平铺的，不是嵌套对象）。
    #[serde(flatten)]
    pub card: TaskCard,
    /// 派活正文（长度无上限 —— 这就是它不在列路径里的原因）。
    pub body: String,
    /// 这个任务的**步骤轨迹**（`team_event.subject = 任务 id` 的审计行，最新在前）。
    ///
    /// 「开工文档」与「完成回报」是两个不同字段（`body` / `summary`），但用户要看的
    /// 是**中间发生了什么**：claim / update / 信号 / 回收……每一步都在审计里。有界
    /// （`MAX_TASK_EVENTS`）+ 截断标记，与成员详情的读法同一纪律。
    pub events: Vec<MemberEventView>,
    /// 还有更早的步骤没取回（读取上界 [`MAX_TASK_EVENTS`]）。
    pub events_truncated: bool,
}

/// 任务步骤轨迹的读取上界（与 `MAX_MEMBER_EVENTS` 同一量级）。
pub const MAX_TASK_EVENTS: usize = 50;

/// 一条审计记录的**成员详情视图**（**不**带 `team_id`：抽屉已经知道它在看谁）。
///
/// `kind` 是开集字符串（见 `store::TeamEventRecord` 的文档）—— 前端不得把它当封闭枚举用，
/// 未知类别要能原样显示，否则一次新增事件类型会让抽屉里的那一行变成空白。
///
/// # 为什么带 `id`（2026-11-30）
///
/// 没有它，读者只能按**数组下标**认行：翻页时新事件插到最前面会让所有下标平移（React key
/// 漂移、去重无从谈起），「这条我看过了」也只能靠内容比较。`id` 是 `team_event` 的
/// `AUTOINCREMENT` 主键，写入顺序即时间顺序，也是分页游标本身。
///
/// 它**不是**任务身份也不是 run 身份：审计行身份只用来定位「这一行」，别拿它当
/// `TaskRef` 或 `runId` 用（红线 12：身份不从别的 id 借）。
#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MemberEventView {
    /// 审计行 id（`team_event.id`，稳定且单调递增）。
    pub id: i64,
    /// 发生时间（epoch 毫秒）。
    pub at: i64,
    /// 事件类别（`claim` / `update` / `signal` / `close_member` …）。
    pub kind: String,
    /// 触发者：成员 id 或 `"system"` / 队长 id。
    pub actor: String,
    /// 被操作对象（任务 id / 成员 id）。
    pub subject: Option<String>,
    /// 附加上下文（后端写的短文本）。
    pub detail: Option<String>,
}

/// 审计行 → 视图（**唯一**投影点：详情、成员抽屉、分页三个读面共用）。
///
/// `append_event` 之后的行一定有 id；读路径的记录来自 `SELECT`，所以 `None` 只可能来自
/// 一条未落库的记录。退化成 0 而不是 panic：一条事件缺 id 可以忍，整个详情页炸掉不行
/// （与 `cursor::into_entry` 的时间戳降级同一口径）。
pub(super) fn event_view(record: crate::agent::team::store::TeamEventRecord) -> MemberEventView {
    MemberEventView {
        id: record.id.unwrap_or_default(),
        at: record.at,
        kind: record.kind,
        actor: record.actor,
        subject: record.subject,
        detail: record.detail,
    }
}

/// 单个任务的详情（点开才拉）。
///
/// 收 [`TaskRef`] 而不是 `task_id: &str`：`t1` 在每个队都存在，只给 id 的实现要么猜一个队、
/// 要么遍历全部队 —— 两种都会让「点开 A 队的 t1，看到 B 队的正文」成为可能
/// （判据：`task_detail_rejects_a_pair_that_does_not_belong`）。
pub fn task_detail(manager: &TeamManager, key: &TaskRef) -> Result<TaskDetail, AppError> {
    let task = require_task(manager, key)?;
    // 步骤轨迹：走 `task_events`（**只**按 `subject` 过滤）—— 任务不是审计的 actor，
    // 借用成员那条 `actor OR subject` 只会在有人回填 `actor = <task id>` 时把
    // 「任务自己干的事」这种不存在的语义读出来。
    let (events, truncated) =
        manager
            .store()
            .task_events(&task.team_id, &task.id, None, MAX_TASK_EVENTS)?;
    let events = events.into_iter().map(event_view).collect();
    Ok(TaskDetail {
        body: task.body.clone(),
        card: TaskCard::from_task(&task),
        events,
        events_truncated: truncated,
    })
}

/// 读一个必须存在的任务（`NotFound` 带完整寻址键）。
///
/// 抽出来是因为「详情」与「步骤轨迹分页」两条读路径都要先过这道门 —— 各自 `ok_or_else`
/// 会让拒绝文案有机会分叉，而分叉后的表现是「同一个任务在详情里能打开、在轨迹里说没有」。
fn require_task(manager: &TeamManager, key: &TaskRef) -> Result<TeamTask, AppError> {
    manager
        .task(key)
        .ok_or_else(|| AppError::NotFound(format!("task `{key}` is not loaded")))
}

/// 一个任务步骤轨迹的**一页**（`team_task_events`，向前翻页）。
///
/// # 为什么不是「详情再带一个 `before` 参数」
///
/// 详情是「点开一次拉一屏」的载荷（含正文），轨迹是「一路往回翻」的载荷。合成一条命令会让
/// 每次翻页都重传正文，而正文可能是一整篇派活文档 —— 那正是详情单独成命令要避免的东西。
#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskEventsPage {
    /// 本页事件（最新在前）。
    pub events: Vec<MemberEventView>,
    /// 还有更早的一页（`events` 已按上界收敛）。
    pub has_more: bool,
}

/// 读一个任务的一页步骤轨迹（`before_id = None` ⇒ 最新一页）。
///
/// 未知 `(team_id, task_id)` → `NotFound`，**不返回空页**：空页会被读成「这条任务没有历史」，
/// 而真实原因是「任务没了」—— 那两句在 UI 上的后果完全不同（前者让人以为活没干，后者该提示
/// 记录已不可查）。
pub fn task_events(
    manager: &TeamManager,
    key: &TaskRef,
    before_id: Option<i64>,
    limit: Option<usize>,
) -> Result<TaskEventsPage, AppError> {
    let task = require_task(manager, key)?;
    // 上界夹取而不是报错：调用方要 5000 条时给它一页（它按 `hasMore` 继续翻），
    // 报错只会把「分页」这件事推回给每个调用方各自实现一遍。
    let limit = limit.unwrap_or(MAX_TASK_EVENTS).clamp(1, MAX_TASK_EVENTS);
    let (events, has_more) =
        manager
            .store()
            .task_events(&task.team_id, &task.id, before_id, limit)?;
    Ok(TaskEventsPage {
        events: events.into_iter().map(event_view).collect(),
        has_more,
    })
}
