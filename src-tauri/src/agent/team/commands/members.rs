//! 团队**成员**命令：可启动清单、成员详情与角色库（persona 预设）。
//!
//! 准入判定在 `admission`（与 `team_spawn` 同源），详情视图在 `view`，角色库读写走
//! `TeamManager`（唯一写入口）—— 命令层只做接收与转发（红线 6）。

use std::sync::Arc;

use super::ids::require_id;
use crate::agent::team::admission::{self, LaunchableAgent};
use crate::agent::team::types::{MemberRole, RolePreset};
use crate::agent::team::view::{self, MemberDetail};
use crate::common::error::AppError;
use crate::common::runtime::run_blocking_result;
use crate::AppStateWrapper;

/// 面板的**能力面**：每个可选 agent 一条 `{ agentId, refusal }`。
///
/// 面板据此置灰并显示原因（prd R0.4：能力缺口必须在 UI 上可见，而不是让用户点到
/// 必然失败的按钮）。
///
/// # 只做三件事（红线 6）
///
/// 取 id 列表 → 交给纯函数 → 返回。准入判定**不在命令里**：它是
/// [`admission::launchable_agents`]（`builtin_configs` × `admission_for` × `launch_refusal`），
/// 与 `team_spawn` / `start_team_session` 共用同一个判据。命令里再写一遍的后果是
/// 「面板说能起、`team_spawn` 拒绝」——两侧各有一套真相，用户看到的是两个互相矛盾的回答。
///
/// # 为什么要包含“不在准入表里”的 agent
///
/// 用户自定义 CLI 就在那份清单里（`AgentManager` 含用户覆盖）。静默漏掉它们，面板上
/// 就不会出现那些永远起不来的选项 —— 看起来像“不支持”，实际是“我们没说”。
///
/// 锁定读出一个 id 清单（`Mutex` 不是阻塞 I/O，不进阻塞池）。
/// 角色决定问哪一条判据：`"lead"` 会额外问「它能不能收到角色 preamble」，
/// 因为队长起来之后没有人能替它 trigger 第一个动作（成员可以靠 `team_send` 的第一条消息）。
/// **不给隐藏默认**：面板的队长选择器传 `lead`，别处传 `worker`，写错了立刻报错而不是悄悄降级。
#[tauri::command]
pub fn team_launchable_agents(
    state: tauri::State<'_, AppStateWrapper>,
    role: String,
) -> Result<Vec<LaunchableAgent>, AppError> {
    let agent_ids: Vec<String> = state
        .agent_manager
        .lock()
        .map_err(AppError::from)?
        .get_agents()
        .into_iter()
        .map(|config| config.id)
        .collect();
    let role = match role.as_str() {
        "lead" => MemberRole::Lead,
        "worker" => MemberRole::Worker,
        other => {
            return Err(AppError::InvalidInput(format!(
                "`role` must be `lead` or `worker`, got `{other}`"
            )))
        }
    };
    Ok(admission::launchable_agents(&agent_ids, role))
}

// ── 角色库（persona 预设；v19）───────────────────────────────────────
//
// 三条都是**本机用户**的入口（无 principal，不碰授权矩阵 —— 与 `team_snapshot` 同一
// 分界，见 `team-domain.md` §8.4）。校验与镜像/库的一致性都在 `TeamManager`（唯一写
// 入口），命令层只做接收与转发（红线 6）。
//
// # 为什么是同步命令（与 `team_list` 同一理由）
//
// 读写都走 `TeamManager` 的镜像 + 锁内的库调用；它们是低频的用户动作（编辑角色库），
// 不是每帧都走的读路径。与 `team_list` 同步形态保持一致，不进阻塞池。

/// 全部角色预设（建队配置的「缺省角色」下拉与角色库管理面的数据源）。
///
/// 载荷有界（[`view::MAX_LISTED_ROLES`] + `truncated`），与 `team_list` 同一红线 4 纪律：
/// 单行有界不等于载荷有界（行数只增不减）。
#[tauri::command]
pub fn team_role_list(
    state: tauri::State<'_, AppStateWrapper>,
) -> Result<view::RoleList, AppError> {
    Ok(view::list_roles(&state.team_manager))
}

/// 保存（新增或编辑）一条角色预设。名字是主键：同名校 = 编辑。
///
/// 校验（非空 / 长度 / 控制字符）在 `TeamManager::save_role` —— persona 正文会进成员
/// argv，拒绝在保存时发生，不静默截断。
#[tauri::command]
pub fn team_role_save(
    state: tauri::State<'_, AppStateWrapper>,
    role: RolePreset,
) -> Result<(), AppError> {
    state.team_manager.save_role(role)
}

/// 删除一条角色预设；未知名字 → `NotFound`。
///
/// 已 spawn 的成员**不受影响**：它们的人设是成员行上的快照（`Persona`），不是引用。
#[tauri::command]
pub fn team_role_delete(
    state: tauri::State<'_, AppStateWrapper>,
    name: String,
) -> Result<(), AppError> {
    state.team_manager.delete_role(name.trim())
}

/// 单个**成员**的详情（**点开才拉**）：花名册行 + 任务 + 待批队列 + 最近事件。
///
/// 与 `team_snapshot` 的分工是红线 4 的时间维度：花名册是「每行恒定小字段」，每次脉冲都要
/// 拉一遍；而这里带任务行与 50 条事件 —— 放进快照就是「每次派活都搬一遍全部成员的全部事件」。
/// 所以它只在用户点开一个成员时走一次 IPC。
///
/// # 三个上界（都在 `view` 里，命令不重复实现）
///
/// - `tasks` ≤ [`view::MAX_BOARD_TASKS`]（+ `tasksTruncated`）；
/// - `awaitingApproval` 是 `tasks` 的子集（AC5 待批队列）；
/// - `events` ≤ [`view::MAX_MEMBER_EVENTS`]（+ `eventsTruncated`），**SQL 侧就有 `LIMIT`**。
///
/// # 读库 ⇒ 阻塞池（红线 3）
///
/// 事件流走 `TeamStore::member_events`（rusqlite 同步 API）。与 `team_snapshot` 同一条路径。
///
/// 未知 `member_id` → `NotFound`（信息里带 id）。成员属于哪个队由它的行回答，
/// 不受调用方传入的团队影响（成员 id 自带 `@{team}` 后缀，但这里**不拆字符串**）。
#[tauri::command]
pub async fn team_member_detail(
    state: tauri::State<'_, AppStateWrapper>,
    member_id: String,
) -> Result<MemberDetail, AppError> {
    let member_id = require_id(member_id, "member_id")?;
    let manager = Arc::clone(&state.team_manager);
    let sessions = crate::app::RegistryMemberSessions::new(Arc::clone(&state.live_sessions));
    run_blocking_result(move || view::member_detail(&manager, &member_id, &sessions)).await
}
