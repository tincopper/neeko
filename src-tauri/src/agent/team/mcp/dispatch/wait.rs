//! `team_wait` —— 后端阻塞等待（design §4.3）。
//!
//! 本文件只做入参校验（目标 `on` / 判据 `until` / 上限 `timeout_s`）与把结局包成
//! [`ToolReply::Wait`]；等待循环本身在 [`crate::agent::team::wait`]。

use crate::agent::team::manager::TeamManager;
use crate::agent::team::mcp::schema::{spec_for, ToolName};
use crate::agent::team::types::TeamPrincipal;
use crate::agent::team::wait::{WaitTargets, WaitUntil};
use crate::common::error::AppError;

use super::core::{ToolReply, WAIT_TIMEOUT_MAX_SECS};
use super::resolve::{member_of_team, task_of_team};
use super::validate::optional_str;

/// `team_wait`：后端阻塞（design §4.3）。
///
/// 三层入参校验后交给 [`crate::agent::team::wait::wait`]：目标（`on`）、判据（`until`）、
/// 上限（`timeout_s`）。**参数错（如拼错 `until`）报错，但 timeout 超上限不报错** ——
/// 参见 [`wait_timeout`] 的注释。
pub(super) async fn team_wait(
    manager: &TeamManager,
    principal: &TeamPrincipal,
    args: &serde_json::Value,
) -> Result<ToolReply, AppError> {
    let wire = spec_for(ToolName::TeamWait).wire;
    let targets = wait_targets(manager, &principal.team_id, wire, args)?;
    let until = wait_until(wire, args)?;
    let timeout = wait_timeout(wire, args)?;
    let outcome =
        crate::agent::team::wait::wait(manager, &principal.team_id, &targets, until, timeout)
            .await?;
    Ok(ToolReply::Wait(outcome))
}

/// `on.members` / `on.tasks` → [`WaitTargets`]。
///
/// **二选一**，不是并集：同时等成员与等任务时，「全部满足」的语义会含混不明
/// （成员空闲不等于它手上的任务已 done）。替调用方猜比报错危险得多。
fn wait_targets(
    manager: &TeamManager,
    team_id: &str,
    wire: &str,
    args: &serde_json::Value,
) -> Result<WaitTargets, AppError> {
    let Some(on) = args.get("on") else {
        return Err(AppError::InvalidInput(format!(
            "missing required argument `on` for {wire}; pass {{\"members\": [\"…\"]}} or {{\"tasks\": [\"…\"]}}"
        )));
    };
    if !on.is_object() {
        return Err(AppError::InvalidInput(format!(
            "`on` for {wire} must be an object with `members` or `tasks`"
        )));
    }
    let members = id_list(wire, on, "members")?;
    let tasks = id_list(wire, on, "tasks")?;
    match (members.is_empty(), tasks.is_empty()) {
        (false, true) => {
            for member_id in &members {
                // 入参阶段就把「外队成员 / 不存在」拦下（不泄漏别队花名册）；
                // 等待循环里因此可以假定目标行都存在。
                member_of_team(manager, team_id, member_id)?;
            }
            Ok(WaitTargets::Members(members))
        }
        (true, false) => {
            for task_id in &tasks {
                task_of_team(manager, team_id, task_id)?;
            }
            Ok(WaitTargets::Tasks(tasks))
        }
        (false, false) => Err(AppError::InvalidInput(format!(
            "`on` for {wire} takes `members` or `tasks`, not both"
        ))),
        (true, true) => Err(AppError::InvalidInput(format!(
            "`on` for {wire} needs a non-empty `members` or `tasks` array"
        ))),
    }
}

/// 对象里的一个可选 id 数组：缺 = 空，类型错 / 空串 = 可读错误。
fn id_list(wire: &str, on: &serde_json::Value, key: &str) -> Result<Vec<String>, AppError> {
    let Some(value) = on.get(key) else {
        return Ok(Vec::new());
    };
    let Some(items) = value.as_array() else {
        return Err(AppError::InvalidInput(format!(
            "`on.{key}` for {wire} must be an array of ids"
        )));
    };
    let mut out = Vec::with_capacity(items.len());
    for item in items {
        match item.as_str().map(str::trim) {
            Some(id) if !id.is_empty() => out.push(id.to_owned()),
            _ => {
                return Err(AppError::InvalidInput(format!(
                    "`on.{key}` for {wire} must be an array of non-empty ids"
                )))
            }
        }
    }
    Ok(out)
}

/// `until` → [`WaitUntil`]；缺省 = `Declared`。
///
/// 缺省取 `declared` 而不是 `any`：队长问「它做完了吗」时，「它说完了」满足不了它
/// （design §6 硬规则 1）。缺省值若取 `any`，最常出现的调用会静默地少等一层。
fn wait_until(wire: &str, args: &serde_json::Value) -> Result<WaitUntil, AppError> {
    let Some(raw) = optional_str(wire, args, "until")? else {
        return Ok(WaitUntil::Declared);
    };
    WaitUntil::parse(raw).ok_or_else(|| {
        AppError::InvalidInput(format!(
            "unknown `until` value `{raw}` for {wire}; known: declared, idle, any"
        ))
    })
}

/// `timeout_s` → `Duration`；缺省 1800 秒，**超过上限就截到 1800（不报错）**。
///
/// # 为什么超出上限不报错
///
/// 队长多给一个 timeout 不该让整次派活失败（它已经把活派出去了，报错只能让它重试）。 而
/// 「截断」保留了它真正想要的东西：一个足够长的等待。反过来，`0` / 负数 / 非整数必须拒绝
/// —— 那是「没给」与「给错了」的混淆，静默降级成默认值会让一个写错的调用看起来成功了。
pub(super) fn wait_timeout(
    wire: &str,
    args: &serde_json::Value,
) -> Result<std::time::Duration, AppError> {
    let Some(value) = args.get("timeout_s") else {
        return Ok(std::time::Duration::from_secs(
            WAIT_TIMEOUT_MAX_SECS.unsigned_abs(),
        ));
    };
    let Some(seconds) = value.as_i64() else {
        return Err(AppError::InvalidInput(format!(
            "`timeout_s` for {wire} must be an integer (seconds)"
        )));
    };
    if seconds < 1 {
        return Err(AppError::InvalidInput(format!(
            "`timeout_s` for {wire} must be at least 1 second"
        )));
    }
    let seconds = seconds.min(WAIT_TIMEOUT_MAX_SECS).unsigned_abs();
    Ok(std::time::Duration::from_secs(seconds))
}
