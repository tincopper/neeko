//! 单元改名的跨域编排：一个 `WorkspaceSession` 搬到新地址时，**两处事实**一起改指。
//!
//! # 为什么它必须在组合根
//!
//! 「单元里有谁」分散在两个互不相识的域里：
//!
//! - 会话条目 —— `live_sessions`（模块文档明确写着**零依赖** `agent::team`）；
//! - 团队的注册地址（`workspace_worktree`）—— `agent::team`（也不该认识 live sessions）。
//!
//! 让任何一侧认识另一侧都会造出跨域私有实现依赖。组合根同时认得两边，于是「搬到新地址」
//! 在这里是**一次**动作而不是两条命令 —— 前端只发一次 IPC（`move_unit`），不存在
//! 「会话搬了、团队没搬」的中间态可见窗口。
//!
//! 与 [`crate::app::session_lifecycle`] 同一条判据：本目录只写「按什么顺序调用谁」与
//! 「失败策略」，「怎么搬」仍各自留在拥有那份事实的域里
//! （[`Registry::move_unit`] / [`TeamManager::retarget_workspace`]）。
//!
//! # 两个步骤与失败策略
//!
//! | 步骤 | 谁做 | 失败 |
//! |------|------|------|
//! | ① 归一（唯一入口 `CheckoutPath::resolve_async`）+ 搬会话条目 | `live_sessions` | **上抛**（前端按删除口径收尾，绝不留旧 key 的孤儿） |
//! | ② 把停在同一棵树上的团队改指新地址 | `agent::team` | 只 `log::warn!` |
//!
//! ② 是**次要事实**：会话搬家是用户看得见的主事实（改名后 agent 继续跑、侧栏那一行还在）。
//! 让一次团队写库失败把已成功的会话搬家回滚成删除，代价不对称。
//!
//! # 顺序不变量
//!
//! 调用方（`git worktree move` 之后）才调本命令：`new_path` 的归一要求**新路径已经存在**，
//! 而 `workspace` 是**旧**地址（目录已改名，不能再拿来解析）。
//!
//! 因此这里取 `target` 走 `project_context` 的投影而**不是** `resolve_project`：后者的默认
//! 入口会给「签名收了 `workspace` 却按 project 取根」放行（护栏
//! `check_workspace_session_addressing` 判据 A2）。两者解析出的 target 完全等价。
//!
//! [`Registry::move_unit`]: crate::live_sessions::Registry::move_unit
//! [`TeamManager::retarget_workspace`]: crate::agent::team::TeamManager::retarget_workspace

use crate::app_state::AppStateWrapper;
use crate::common::error::AppError;
use crate::common::git::{CheckoutPath, WorkspaceSession};

/// 单元改名：把会话条目与团队的注册地址一起改指**新地址**，返回后端铸造的新身份串。
///
/// 返回的字符串是**归一后的 canonical 身份**（`CheckoutPath` 铸造）—— 前端拿它当激活态与
/// 新 tab 空间键。前端正则派生的新路径在符号链接根上与它不同形，不得直接当身份用
/// （红线 8/12：派生串不写身份）。
///
/// 命令层只做拆参数 + 调度（红线 6）：编排的两半都在拥有那份事实的域里。
#[tauri::command]
pub async fn move_unit(
    workspace: WorkspaceSession,
    new_path: String,
    state: tauri::State<'_, AppStateWrapper>,
    app_handle: tauri::AppHandle,
) -> Result<String, AppError> {
    let (environment, _root) = state.project_context(&workspace.project_id)?;
    let target = environment.to_exec_target();
    let unit = CheckoutPath::resolve_async(&target, &new_path).await?;
    let identity = unit.identity().to_string();
    let to = WorkspaceSession::of(workspace.project_id.clone(), Some(identity.clone()));

    let sessions = crate::live_sessions::lifecycle::move_unit_and_notify(
        &state.live_sessions,
        Some(&app_handle),
        &workspace,
        &to,
    );

    // 团队侧是**次要事实**：失败只降级成一条日志，绝不回滚已成功的会话搬家。
    // 主 checkout（`None`）没有 worktree 维度可搬 —— 那里的团队本来就注册在主仓身份上。
    let teams = match workspace.worktree_path.as_deref() {
        Some(from) => {
            let manager = std::sync::Arc::clone(&state.team_manager);
            let from = std::path::PathBuf::from(from);
            let to = std::path::PathBuf::from(identity.clone());
            match crate::common::runtime::run_blocking_result(move || {
                manager.retarget_workspace(&from, &to)
            })
            .await
            {
                Ok(retargeted) => retargeted,
                Err(err) => {
                    log::warn!(
                        "[unit_rename] retargeting the teams of {} failed: {err}",
                        workspace.project_id
                    );
                    0
                }
            }
        }
        None => 0,
    };

    log::info!(
        "[unit_rename] renamed unit of {}: {} -> {identity} (sessions: {sessions}, teams: {teams})",
        workspace.project_id,
        workspace.worktree_path.as_deref().unwrap_or("<main>"),
    );
    Ok(identity)
}
