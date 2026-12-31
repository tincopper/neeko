//! 团队**生命周期**命令：建队 / 关闭 / 恢复 / 删除 / 重命名。
//!
//! 这些命令改变团队本身的存续（进程、行、显示名）。判据与执行都在
//! `execution` / `resume` / `manager` —— 命令层只做参数校验 + 调度（红线 6）。
//!

use std::sync::Arc;

use super::ids::require_id;
use crate::agent::team::execution;
use crate::agent::team::launch::no_endpoint;
use crate::agent::team::resume::{self, TeamResumeReport};
use crate::agent::team::types::{TeamConfig, TeamState};
use crate::common::error::AppError;
use crate::common::runtime::run_blocking_result;
use crate::common::utils::time::now_millis;
use crate::AppStateWrapper;

/// `start_team_session` 的返回：**队长能行动的三样**（队 / 成员 / 落脚的终端）。
///
/// `rename_all = "camelCase"` **不是风格**：前端读的是 `session.teamId` / `session.terminalId`。
/// 漏了它，表现是「团队『undefined』已建立，但队长进程没有落地」—— 命令成功、PTY 也在跑，
/// 界面上却什么都没发生（`every_command_payload_uses_camel_case_wire_keys` 钉住这条）。
#[derive(Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TeamSession {
    /// 新团队 id。
    pub team_id: String,
    /// 队长成员 id（`lead@{team}`）。
    pub member_id: String,
    /// 队长 PTY 的会话 id —— 前端据此在 dock 里打开那个终端。
    ///
    /// 理论上是 `Some`（`execution::start_member` 已成功）；`None` 只会出现在「成员行绑定时
    /// 被别处改坏」这种不一致上，保留可空是为了不假装。
    pub terminal_id: Option<String>,
    /// 队员 MCP 配置里要连的端点（与执行层同源，便于排查）。
    pub endpoint_url: String,
    /// 队长的 agent（`AgentConfig.id`）。
    ///
    /// **随建队响应一起回**，前端 tab 栏据此显示品牌图标 —— 从快照里找会让图标
    /// 依赖一个时序（快照拉回来之前 tab 已经画出来了，那一帧是通用终端图标）。
    pub lead_agent_id: String,
}

/// 以队长身份开一个会话（建队 + 起队长 PTY）。
///
/// 参数：
/// - `project_id`：拥有这个团队**执行环境**的项目 id。**必须**是前端的 `activeProjectId`，
///   **不是**从路径猜出来的：环境归属是项目的事实，而 `project_path` 可能是落在项目目录
///   之外的工作树（`~/.neeko/worktrees/<name>`）。未知 id 在**任何写入之前**拒绝 ——
///   否则晚到的失败会在库里留下一个已建好、永远起不来的孤儿团队。
/// - `agent_id`：队长用哪个 CLI（必须是准入表里的 A 档，注入方式已实现，**且能收到角色
///   preamble** —— `prompt_argv` 为空的行会在这里被拒绝，理由原样返回）。
/// - `project_path`：团队根（**绝对**路径；会被规范化成信任根）。
/// - `workspace_worktree`：团队所在的**工作树**（前端 `activeWorkspace.worktreePath`）；
///   `None` = 主 checkout。它是**地址**（工作区身份的一半），不是随便一个目录：
///   校验在 [`AppStateWrapper::resolve_workspace`]（worktree 归属的唯一校验入口），
///   且规范化后的团队根必须**等于**该地址给出的根 —— 否则「团队跑在 A 单元、记录说 B 单元」，
///   历史会把它归到错的工作区（而那种错在面板上看不出来）。
/// - `name`：团队显示名（缺省取项目目录名）。
/// - `config`：团队组成配置（候选池 / 成员上限 / 三个缺省值）；`None` = 全默认。
///   校验在**写库之前**（同 `plan_team` 的拒绝顺序）：池内每一项必须真能当成员、上限在
///   `1..=MAX_MEMBERS_LIMIT`、默认 worktree 必须落在团队根内。判据见
///   `bootstrap::validate_config`。
#[tauri::command]
pub async fn start_team_session(
    state: tauri::State<'_, AppStateWrapper>,
    project_id: String,
    agent_id: String,
    project_path: String,
    workspace_worktree: Option<String>,
    name: Option<String>,
    config: Option<TeamConfig>,
) -> Result<TeamSession, AppError> {
    // 编排整体在 [`crate::agent::team::launch::start_team`]：Tasks 面板的「派给新团队」
    // 是同一个动作，只是它还要把工作项上下文交给队长（那里传 `initial_prompt`）。
    // 本命令**不传** —— Team 面板建队时用户自己的第一句话在队长 tab 里打。
    let started = crate::agent::team::launch::start_team(
        &state,
        crate::agent::team::launch::StartTeamInput {
            project_id,
            agent_id,
            project_path,
            workspace_worktree,
            name,
            config,
            initial_prompt: None,
        },
    )
    .await?;

    Ok(TeamSession {
        team_id: started.team_id,
        member_id: started.member_id,
        terminal_id: Some(started.terminal_id),
        endpoint_url: started.endpoint_url,
        lead_agent_id: started.lead_agent_id,
    })
}

/// `team_close` 的返回（面板用）：**扁平**，不背 MCP 的工具信封（`{"closed": {...}}`）。
///
/// 面板与队长看到的是同一次关闭，只是信封不同：队长经工具面拿工具回复，
/// 面板经这条命令拿 `ClosedReply`；两者都由同一个
/// [`crate::agent::team::execution::CloseOutcome`] 构造，**没有第三份事实**。
///
/// # 为什么不复用工具回复
///
/// 工具回复是**线协议**词汇（变体名就是 wire 名、带 serde 属性、形状是外部标记枚举）。
/// 本地入口若认识它，就必须构造 `{"closed": {...}}` 那个信封或者解它的变体 —— 而这条命令的
/// 载荷是扁平的，两者形状本就不同。认识它的唯一后果是：团队域的本地入口被绑在一条它并不
/// 使用的协议上（改线协议会让面板跟着改）。判据：
/// `the_local_entry_does_not_depend_on_the_mcp_vocabulary`。
#[derive(Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ClosedReply {
    /// 被关闭的团队。
    pub team_id: String,
    /// 单成员关闭的目标；整队关闭为 `None`。
    pub member_id: Option<String>,
    /// **本次真的关掉的**成员（决定层的待关列表在执行后回写成事实）。
    pub members_closed: Vec<String>,
    /// 关不掉的成员与原因。成功路径恒空 —— 有失败时整次调用以 `Err` 结束。
    pub members_failed: Vec<(String, String)>,
    /// 执行后的真实团队状态（整队成功 = `closed`；有成员关不掉 = `closing`）。
    pub team_state: TeamState,
    /// 诚实面：`graceful` 未兑现、队长自身 PTY 不由本次关闭、worktree 一律保留。
    pub notes: Vec<String>,
}

impl ClosedReply {
    /// 从**执行之后**的事实构造（唯一的构造点）。
    fn from_outcome(outcome: execution::EffectOutcome) -> Result<Self, AppError> {
        match outcome {
            execution::EffectOutcome::Closed(closed) => Ok(Self {
                team_id: closed.team_id,
                member_id: closed.member_id,
                members_closed: closed.members_closed,
                members_failed: closed.members_failed,
                team_state: closed.team_state,
                notes: closed.notes,
            }),
            other => Err(AppError::Unknown(format!(
                "closing a team produced {other:?} instead of a close outcome"
            ))),
        }
    }
}

/// 以**本机用户**身份关闭团队（面板入口）。
///
/// # 与 MCP 工具的关系
///
/// 同一个决策函数（`execution::plan_close`）与同一条执行路径
/// （`execution::apply_effect(Effect::Close(..))`）：差别只在「谁能关」—— MCP 走授权矩阵
/// （队长），本地走本机用户（命令层模块文档：本地入口不做 principal 校验）。**判据不许复制**，
/// 所以这里不重写任何关闭规则。
///
/// # 为什么走 `Effect` 而不是工具回复
///
/// `Effect` 是**领域**副作用（不是线协议词汇）：本入口只是「本机用户要求关闭」的另一个
/// 来源，它没有工具信封、也没有模型上下文。判据：
/// `the_local_entry_does_not_depend_on_the_mcp_vocabulary`。
///
/// # 顺序（design §7.1）
///
/// 决策（校验 + `Active → Closing` + 审计，写库 ⇒ 阻塞池）→ 执行（关 PTY → 归档成员 →
/// 作废凭证 → 全部成功才落 `closed`）。有成员关不掉时**停在 `closing`**，错误里点名，
/// 可重试 —— 这是可查询的诚实状态，不是半生不死。
///
/// # 为什么需要 `team_surface`
///
/// 执行那一半要 `credentials`（作废凭证）与 `executor`（关 PTY）。端点没起来时它们不存在，
/// 此时**不假装能关**：拒绝并说明原因（一个「关了但进程还在」的队比报错更糟）。
#[tauri::command]
pub async fn team_close(
    state: tauri::State<'_, AppStateWrapper>,
    team_id: String,
    member_id: Option<String>,
    graceful: Option<bool>,
) -> Result<ClosedReply, AppError> {
    let team_id = require_id(team_id, "team_id")?;
    let surface = state.team_surface().ok_or_else(no_endpoint)?;
    let manager = Arc::clone(&state.team_manager);
    let runtime = Arc::clone(&state.runtime);
    let now = now_millis();

    // 决策：写库 ⇒ 阻塞池（红线 3）。
    let plan = Arc::clone(&runtime)
        .spawn_blocking(move || {
            execution::plan_close(
                manager.as_ref(),
                &team_id,
                member_id.as_deref(),
                graceful.unwrap_or(true),
                now,
            )
        })
        .await
        .map_err(|err| AppError::Unknown(format!("planning the close failed: {err}")))??;

    // 执行：与 MCP 入口**同一条**路径（关 PTY → 归档 → 作废凭证 → 落终态）。
    let outcome = execution::apply_effect(
        &runtime,
        surface.credentials.as_ref(),
        surface.executor.as_ref(),
        &state.team_manager,
        &execution::Effect::Close(plan),
    )
    .await?;
    ClosedReply::from_outcome(outcome)
}

/// **恢复**一个团队（或其中一名成员）的**进程**，续接各自的原生会话。
///
/// # 恢复不是「把旧进程找回来」
///
/// 进程句柄是进程期资源（跨重启必死），可恢复的只有成员行（身份）与 `agent_session_id`
/// （这个成员的对话）。所以本命令的动作是**重建资源**：`admit` → `provision` → `spawn`，
/// 唯一差别是启动行开头多一段该 CLI 自己的续接片段（`--resume <id>` / `resume <id>` /
/// `--session <id>` …）。片段由会话域的适配器给（红线 15），位置由执行层定。
///
/// # 两个入口，一个命令
///
/// `member_id = None` ⇒ 整个队（每个未封存成员）；`Some` ⇒ 只恢复那一个。不新增第二个
/// 命令名：成员级恢复与整队恢复是同一件事的两个范围，拆成两个命令会让「幂等 / 拒绝理由 /
/// 报告形状」各写两遍。
///
/// # 幂等与拒绝（判据不在这一层）
///
/// 已 live 的成员跳过（活性问 `live_sessions`，红线 17）；`sealed` 团队 / `closing` 团队
/// 拒绝；封存成员不在候选集里。全部在 [`resume::resume_team`]（域内唯一实现）。
///
/// # 为什么要 `team_surface`
///
/// 执行那一半要 `credentials`（签发并认门）与 `executor`（起 PTY）。端点没起来时它们不存在，
/// 此时**不假装能恢复**（一个「恢复了但起不来」的队比报错更糟）。
#[tauri::command]
pub async fn team_resume(
    state: tauri::State<'_, AppStateWrapper>,
    team_id: String,
    member_id: Option<String>,
) -> Result<TeamResumeReport, AppError> {
    let team_id = require_id(team_id, "team_id")?;
    let member_id = match member_id {
        Some(id) => Some(require_id(id, "member_id")?),
        None => None,
    };
    let surface = state.team_surface().ok_or_else(no_endpoint)?;
    let sessions = crate::app::RegistryMemberSessions::new(Arc::clone(&state.live_sessions));
    resume::resume_team(
        &state.team_manager,
        &sessions,
        surface.credentials.as_ref(),
        surface.executor.as_ref(),
        &team_id,
        member_id.as_deref(),
    )
    .await
}

/// **永久删除**一个已关闭的团队（面板列表行上的「删除」）。
///
/// # 为什么这是第八个入口，而不是 `team_close` 的一个参数
///
/// 两件事的**不可逆程度**不同：关闭是可重试的（有成员关不掉时团队停在 `closing`，再调一次
/// 就是同一个目标集重走一遍）；删除把行连同成员 / 任务 / 审计一起抹掉，`team_list` 再也
/// 看不到它。把后者做成前者的参数（`team_close(destroy=true)`），等于让一次「重试关闭」
/// 的调用多带一个能毁数据的布尔 —— 而它长得和关闭一模一样。
///
/// # 为什么这里**不需要** `team_surface`
///
/// 关闭需要它（要 `credentials` 作废凭证、要 `executor` 关 PTY）。删除**一个已 `closed` 的
/// 队**两者都不需要：成员已全部归档（`token_hash` 清空、`terminal_id` 清空），进程按关闭
/// 协议已经不再被本域持有。所以端点没起来时「删一个已关的队」依然成立 —— 拒绝它只会让
/// 用户在端点故障时连清理历史都做不到。
///
/// 状态判据不在本层：它落在 [`TeamManager::delete_team`]（域内唯一写入口，红线 6）。
/// 这里只做「参数校验 + 进阻塞池」。
///
/// # 阻塞池（红线 3）
///
/// 删行是 SQLite 同步写（`TeamStore::delete_team`），且级联要删三张子表 —— 放进阻塞池。
///
/// 未知 `team_id` → `NotFound`；`active` / `closing` → `Conflict`（信息里点名状态与下一步）。
#[tauri::command]
pub async fn team_delete(
    state: tauri::State<'_, AppStateWrapper>,
    team_id: String,
) -> Result<(), AppError> {
    let team_id = require_id(team_id, "team_id")?;
    let manager = Arc::clone(&state.team_manager);
    run_blocking_result(move || manager.delete_team(&team_id)).await
}

/// 改团队的**显示名**（列表行上的「重命名」）。
///
/// # 状态判据不在本层（名字不参与任何判据）
///
/// 与 `team_close` / `team_resume` 不同，它**没有**状态前置条件：封存的队也能改名
/// （封存锁住的是进程与恢复，不是用户给这一行贴的标签）。名字的判据（空 / 控制字符 /
/// 超预算）与未知团队都在 [`TeamManager::rename_team`] 里（域内唯一写入口，红线 6）。
///
/// # 阻塞池（红线 3）
///
/// 改名是一次 SQLite 写（`TeamStore::upsert_team` + 一条审计行），放进阻塞池。
///
/// 成功后**不回载荷**：名字的新值经脉冲 + `team_list` 重取到达列表，与 `team_close` / `team_delete`
/// 的回报口径一致（不在命令层再造第二个事实源）。
#[tauri::command]
pub async fn team_rename(
    state: tauri::State<'_, AppStateWrapper>,
    team_id: String,
    name: String,
) -> Result<(), AppError> {
    let team_id = require_id(team_id, "team_id")?;
    let manager = Arc::clone(&state.team_manager);
    run_blocking_result(move || manager.rename_team(&team_id, &name)).await
}
