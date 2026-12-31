//! 团队**只读面**命令：团队清单、团队配置面（options）与团队快照。
//!
//! 三条都是面板拉数据的入口，推导分别在 `view` / `options`（与 MCP 工具同源）。

use std::sync::Arc;

use super::ids::require_id;
use crate::agent::team::options::{self, TeamOptions};
use crate::agent::team::view::{self, TeamSnapshot};
use crate::common::error::AppError;
use crate::common::runtime::run_blocking_result;
use crate::AppStateWrapper;

/// 面板的**团队配置面**：这个队允许谁当成员 / 还能加几个 / 缺省值是什么。
///
/// # 两个出口，一个函数
///
/// - `team_id = None` → **建队前**的目录（池子 = 全部可启动、默认值 = 全局默认），
///   供面板在用户勾选之前展示可选项；
/// - `team_id = Some(id)` → 该团队的实际配置。
///
/// 两条都走 [`options::options_for`] / [`options::default_options`]（同一个 `resolve`），
/// 与 MCP 工具 `team_options` 同源 —— 面板与队长读到的是同一份推导，不是两份长得像的
/// 清单。**不要**在前端把 `team_launchable_agents` 与这里拼起来：前者是「这台机器上谁能
/// 当成员」，后者是「这个队允许谁」（含上限与默认）。
///
/// # 为什么这条命令**不**进阻塞池
///
/// 它读的两样东西都在 `TeamManager` 的内存镜像里（团队行 + 花名册计数），锁内无 I/O ——
/// 与 `team_snapshot`（走 `TeamStore::list_members`，真读库）不同。MCP 那一侧也只有
/// 同样的两样东西（端点不持有 `AgentManager`），所以两个出口在这一点上完全对称。
///
/// 未知 `team_id` → `NotFound`（与 `team_snapshot` 同一句话）。
#[tauri::command]
pub fn team_options(
    state: tauri::State<'_, AppStateWrapper>,
    team_id: Option<String>,
) -> Result<TeamOptions, AppError> {
    let Some(team_id) = team_id else {
        return Ok(options::default_options(0));
    };
    let team_id = require_id(team_id, "team_id")?;
    let team = state
        .team_manager
        .team(&team_id)
        .ok_or_else(|| AppError::NotFound(format!("team `{team_id}` is not loaded")))?;
    let member_count = state.team_manager.member_count(&team_id);
    Ok(options::options_for(&team, member_count))
}

/// 这台机器上有哪些团队（**重启后重开自己的队**的入口）。
///
/// # 为什么这条读命令不进阻塞池
///
/// [`view::list_teams`] 只读 `TeamManager` 的内存镜像（团队行 + 成员数 + 任务行都是 `load`
/// 时 hydrate 的，与库同一把锁内一起改），锁内**没有 I/O** —— 与 `team_options` 同一个理由。
/// 进阻塞池只会给一个纯内存读加一次线程跳转。
///
/// # 载荷有界（红线 4）
///
/// 至多 [`view::MAX_LISTED_TEAMS`] 行 + `truncated`：历史团队只增不减（app 重启会把它们全部
/// hydrate 回来），所以「列出所有队」必须有界，而不是靠「用户不会建很多队」。
///
/// # 不按队过滤
///
/// 它回答的是「这台机器上有哪些队」，不是「我所在的队」。与 MCP 工具 `team_list` 同源
/// （同一个 [`view::list_teams`]）。
#[tauri::command]
// project_id = 项目过滤（面板按 `activeProjectId` 传）；`None` = 不过滤（全部团队）。
pub fn team_list(
    state: tauri::State<'_, AppStateWrapper>,
    project_id: Option<String>,
) -> Result<view::TeamList, AppError> {
    Ok(view::list_teams_scoped(
        &state.team_manager,
        project_id.as_deref(),
    ))
}

/// 团队快照（面板的数据源）。
///
/// 载荷：`{ team, members, tasks, tasksTruncated }`（camelCase，同仓里 `team_status` 的口径）。
/// `tasks` 里**没有** `body`（红线 4：派活正文长度无上限，见 [`view`] 的模块文档）；要正文
/// 走 [`team_task_detail`]。任务数超过 [`view::MAX_BOARD_TASKS`] 时截断并置
/// `tasks_truncated`（列载荷上界，不是分页）。
///
/// 未知 `team_id` → `NotFound`（信息里带 id）。
#[tauri::command]
pub async fn team_snapshot(
    state: tauri::State<'_, AppStateWrapper>,
    team_id: String,
) -> Result<TeamSnapshot, AppError> {
    let team_id = require_id(team_id, "team_id")?;
    let manager = Arc::clone(&state.team_manager);
    let sessions = crate::app::RegistryMemberSessions::new(Arc::clone(&state.live_sessions));
    run_blocking_result(move || view::team_snapshot(&manager, &team_id, &sessions)).await
}
