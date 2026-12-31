//! 任务板工具 —— `task_create` / `task_claim` / `task_update` / `task_retry` / `task_list`。
//!
//! 只做入参翻译与授权后的委派；状态机裁决（认领、改派、预算）在 `manager::tasks`。

use crate::agent::team::manager::TeamManager;
use crate::agent::team::mcp::schema::{spec_for, ToolName};
use crate::agent::team::types::{MemberRole, TeamPrincipal, TeamTask, TeamTaskState};
use crate::common::error::AppError;
use crate::common::utils::time::now_millis;

use super::core::ToolReply;
use super::resolve::{assignee_arg, depends_on_arg, next_task_id, task_of_team};
use super::validate::{
    artifacts_arg, lease_ttl_arg, optional_str, parse_any_state, parse_updatable_state,
    required_str, workspace_arg,
};

/// `task_create`：派活（队长）。
///
/// `assignee` 是**计划事实**（谁该做），不是认领：它只写进任务行，`state` / `owner` /
/// `claimed_at` 一律不动（起租约的是 `task_claim`，见 design §1）。
pub(super) fn create(
    manager: &TeamManager,
    principal: &TeamPrincipal,
    args: &serde_json::Value,
) -> Result<ToolReply, AppError> {
    let wire = spec_for(ToolName::TaskCreate).wire;
    let title = required_str(wire, args, "title")?;
    let body = required_str(wire, args, "body")?;
    let workspace = workspace_arg(wire, args)?;
    let depends_on = depends_on_arg(manager, &principal.team_id, wire, args)?;
    let lease_ttl = lease_ttl_arg(wire, args)?;
    let assignee = Some(assignee_arg(manager, &principal.team_id, wire, args)?);

    let task = TeamTask {
        // 任务 id 形如 `t{seq}`（design §2），seq 是**本队板**的水位线
        // （`store::TeamStore::next_task_seq(team_id)`）：任务 id 是队内标识符，
        // 主键是 `(team_id, id)`，所以每个队的板都从 `t1` 开始。
        // 并发创任务时两边可能算出同一个 id，但那会让 `create_task` 报 `Conflict`
        // （可见的重试），而不是静默覆盖别人的任务。
        id: next_task_id(manager, &principal.team_id)?,
        team_id: principal.team_id.clone(),
        title: title.to_owned(),
        body: body.to_owned(),
        state: TeamTaskState::Pending,
        owner: None,
        // 指派 ≠ 认领：这里只写计划事实，`state` / `owner` / `claimed_at` 保持初值。
        assignee,
        workspace,
        depends_on,
        claimed_at: None,
        lease_ttl,
        summary: None,
        summary_truncated: false,
        artifacts: vec![],
        reclaim_count: 0,
    };
    Ok(ToolReply::Task(manager.create_task(task)?))
}

/// `task_claim`：原子认领（状态机裁决在 manager）。
pub(super) fn claim(
    manager: &TeamManager,
    principal: &TeamPrincipal,
    args: &serde_json::Value,
) -> Result<ToolReply, AppError> {
    let wire = spec_for(ToolName::TaskClaim).wire;
    let task_id = required_str(wire, args, "task_id")?;
    let (key, _) = task_of_team(manager, &principal.team_id, task_id)?;
    Ok(ToolReply::Task(manager.claim_task(
        &key,
        &principal.member_id,
        now_millis(),
    )?))
}

/// `task_update`：显式声明（L2）。
pub(super) fn update(
    manager: &TeamManager,
    principal: &TeamPrincipal,
    args: &serde_json::Value,
) -> Result<ToolReply, AppError> {
    let wire = spec_for(ToolName::TaskUpdate).wire;
    let task_id = required_str(wire, args, "task_id")?;
    let raw_state = required_str(wire, args, "state")?;
    let (key, task) = task_of_team(manager, &principal.team_id, task_id)?;

    // design §3.2 的 `task_update(他人任务)` 行：Worker ❌ / Lead ✅。
    // 归属是「读任务表才能判」的格，所以它在这里而不是 `authorize`。
    //（队长穿过这一格后的路径是 `force_done`，那条走 manager 的审计；
    //  本层不代替 manager 做最终裁决。）
    if principal.role == MemberRole::Worker
        && task.owner.as_deref() != Some(principal.member_id.as_str())
    {
        return Err(AppError::Conflict(format!(
            "task `{task_id}` is owned by {:?}, not `{}`; only its owner (or the lead via force_done) may update it",
            task.owner, principal.member_id
        )));
    }

    let state = parse_updatable_state(wire, raw_state)?;
    let summary = optional_str(wire, args, "summary")?;
    let artifacts = artifacts_arg(wire, args)?;
    Ok(ToolReply::Task(manager.update_task(
        &key,
        &principal.member_id,
        state,
        summary,
        artifacts.as_deref(),
        now_millis(),
    )?))
}

/// `task_retry`：重试失败 / 冻结的任务（队长专属）。
///
/// 状态门、预算清零与改派校验全部在 `manager::retry_task`（本地命令与工具面共用同一条
/// 判据）；本层只做入参翻译与授权。**无副作用**（不碰进程）—— `ToolReply::Task` 在
/// `effect_for` 里本就映射 `None`，不新增回复变体。
pub(super) fn retry(
    manager: &TeamManager,
    principal: &TeamPrincipal,
    args: &serde_json::Value,
) -> Result<ToolReply, AppError> {
    let wire = spec_for(ToolName::TaskRetry).wire;
    let task_id = required_str(wire, args, "task_id")?;
    let assignee = optional_str(wire, args, "assignee")?;
    let (key, _) = task_of_team(manager, &principal.team_id, task_id)?;
    Ok(ToolReply::Task(manager.retry_task(
        &key,
        &principal.member_id,
        assignee,
        now_millis(),
    )?))
}

/// `task_list`：板视图（可按状态过滤，不过滤 = 全部）。
pub(super) fn list(
    manager: &TeamManager,
    principal: &TeamPrincipal,
    args: &serde_json::Value,
) -> Result<ToolReply, AppError> {
    let wire = spec_for(ToolName::TaskList).wire;
    let filter = match args.get("state") {
        None => None,
        Some(serde_json::Value::String(raw)) => Some(parse_any_state(wire, raw)?),
        Some(_) => {
            return Err(AppError::InvalidInput(format!(
                "`state` for {wire} must be a string"
            )))
        }
    };
    let tasks = manager
        .tasks(&principal.team_id)
        .into_iter()
        .filter(|task| filter.is_none_or(|state| state == task.state))
        .collect();
    Ok(ToolReply::Tasks(tasks))
}
