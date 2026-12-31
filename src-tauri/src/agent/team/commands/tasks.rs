//! 团队**任务板**命令：任务详情、步骤轨迹与人工重试。
//!
//! 视图构造在 `view`，重试的状态判据在 `manager` —— 命令里不留一条状态规则（红线 6）。

use std::sync::Arc;

use super::ids::require_id;
use crate::agent::team::types::{TaskRef, TeamTask};
use crate::agent::team::view::{self, TaskDetail, TaskEventsPage};
use crate::common::error::AppError;
use crate::common::runtime::run_blocking_result;
use crate::common::utils::time::now_millis;
use crate::AppStateWrapper;

/// 单个任务的详情（**点开才拉**）：列视图 + 派活正文。
///
/// 与「成员 transcript 按需拉取」同一条原则（design §7.3）：默认载荷只带恒定小的列，
/// 正文/全文只在用户真的要看的时候走一次 IPC。
///
/// # 两个参数都必填，且顺序固定 `(team_id, task_id)`
///
/// 任务 id 是**队内**标识符（每个队的板都从 `t1` 开始），所以 `task_id` 单独一个不构成
/// 寻址（[`TaskRef`]）。这里是**本地 IPC**入口，没有 principal 可以代答「哪个队」——
/// 模型侧（MCP 工具）的 `team_id` 来自 token，本机面板的只能由调用方显式给
/// （`TaskCard::team_id` 就是让它不必猜父级的那一列）。
///
/// 未知 `(team_id, task_id)` 组合 → `NotFound`。**不许回落到别的队的同名任务**：
/// 那正是「`t1` 在每个队都存在」这个事实的反面事故。
#[tauri::command]
pub async fn team_task_detail(
    state: tauri::State<'_, AppStateWrapper>,
    team_id: String,
    task_id: String,
) -> Result<TaskDetail, AppError> {
    let team_id = require_id(team_id, "team_id")?;
    let task_id = require_id(task_id, "task_id")?;
    let manager = Arc::clone(&state.team_manager);
    run_blocking_result(move || view::task_detail(&manager, &TaskRef::new(team_id, task_id))).await
}

/// 一个任务的**步骤轨迹**（`team_task_events`，向前翻页）。
///
/// # 为什么不是 `team_task_detail` 的一个参数
///
/// 详情是「点开拉一屏」的载荷（含派活正文），轨迹是「一路往回翻」的载荷。合成一条命令会让
/// 每次翻页都重传正文 —— 而正文可能是一整篇文档，正是详情单独成命令要避免的东西。
///
/// # 游标是上一页最旧那条的 `id`
///
/// 审计表只追加：翻页期间新事件插在最前面，offset 分页会把看过的行重新交回来。`before_id`
/// 以「上一页最旧那条」为界，翻过的部分是稳定的。
///
/// 未知 `(team_id, task_id)` → `NotFound`，**不返回空页**（空页会被读成「没有历史」）。
#[tauri::command]
pub async fn team_task_events(
    state: tauri::State<'_, AppStateWrapper>,
    team_id: String,
    task_id: String,
    before_id: Option<i64>,
    limit: Option<usize>,
) -> Result<TaskEventsPage, AppError> {
    let team_id = require_id(team_id, "team_id")?;
    let task_id = require_id(task_id, "task_id")?;
    let manager = Arc::clone(&state.team_manager);
    run_blocking_result(move || {
        view::task_events(&manager, &TaskRef::new(team_id, task_id), before_id, limit)
    })
    .await
}

/// 重试一个失败 / 冻结的任务（**本机用户**的面板入口）。
///
/// 与队长经 MCP 调 `task_retry` 是**同一条** `manager::retry_task` 判据：状态门
/// （只接 `failed` / `blocked`，`done` 拒绝并指向建新任务）、预算清零（人工重试 =
/// 新预算，仍受 [`crate::agent::team::lease::MAX_RECLAIM_COUNT`] 约束）与改派校验
/// （`assignee` 走 `assignee_value`，与 `task_create` 同一份）都在 manager —— 本层
/// 只做寻址与调度（红线 6）。actor 是本队的队长成员行（`lead@{team}`，id 形状由
/// [`crate::agent::team::bootstrap::LEAD_NAME`] 固定）—— 审计行因此与工具面的重试
/// 同构，面板的步骤轨迹不用区分「谁点的」。
#[tauri::command]
pub async fn team_task_retry(
    state: tauri::State<'_, AppStateWrapper>,
    team_id: String,
    task_id: String,
    assignee: Option<String>,
) -> Result<TeamTask, AppError> {
    let team_id = require_id(team_id, "team_id")?;
    let task_id = require_id(task_id, "task_id")?;
    let manager = Arc::clone(&state.team_manager);
    let actor = format!("{}@{team_id}", crate::agent::team::bootstrap::LEAD_NAME);
    run_blocking_result(move || {
        manager.retry_task(
            &TaskRef::new(team_id, task_id),
            &actor,
            assignee.as_deref(),
            now_millis(),
        )
    })
    .await
}
