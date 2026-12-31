//! 团队板视图与团队清单：快照 / 状态 / 列表投影（含红线 4 的载荷上界常量）。

use super::member::{roster, MemberSessionLookup, MemberStatusView};
use super::task::TaskCard;
use crate::agent::team::manager::TeamManager;
use crate::agent::team::types::{Team, TeamState, TeamTaskState};
use crate::common::error::AppError;
use crate::common::utils::time::now_millis;

/// 任务板列路径的硬上限（[`TeamSnapshot::tasks`] 至多这么多行）。存在理由见模块文档。
pub const MAX_BOARD_TASKS: usize = 200;

/// 团队列表的硬上限（[`TeamList::teams`] 至多这么多行）。
///
/// # 为什么团队列表也要有界（历史团队会一直累积）
///
/// 与 [`MAX_BOARD_TASKS`] 同一条红线 4 纪律：**单次载荷不许无界**。任务板的上界是「一个
/// 团队最多多少活」，这里的是「这台机器上曾经有多少队」—— 后者只增不减（app 重启会
/// hydrate 全部历史团队），所以更需要一个明确的截断点，而不是靠「用户不会建很多队」。
///
/// 超出时**不报错、不静默丢**：置 [`TeamList::truncated`]，面板能说「只显示了最近 50 个」。
pub const MAX_LISTED_TEAMS: usize = 50;

/// 角色库的硬上限（[`RoleList::roles`] 至多这么多条）。
///
/// 与 [`MAX_LISTED_TEAMS`] **同一条红线 4 纪律**（单次载荷不许无界）：单条预设已被
/// `validate_role` 限住（name ≤64 chars、preamble ≤350 chars），但**行数**是用户自建、
/// 只增不减 —— 「单行有界」不等于「载荷有界」，2000 条就够 2MB。角色库和团队清单是
/// 同性质的低频管理面，上界也应同形：超出时置 [`RoleList::truncated`]，不静默丢。
pub const MAX_LISTED_ROLES: usize = 200;

/// 角色库列表（`team_role_list` 的载荷）：预设行 + 是否被 [`MAX_LISTED_ROLES`] 截断。
#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RoleList {
    /// 按创建时间再按名字排序的预设（稳定序，见 `TeamManager::list_roles`）。
    pub roles: Vec<crate::agent::team::types::RolePreset>,
    /// 是否还有更多预设没被列出。
    pub truncated: bool,
}

/// 团队列表的一条（`team_list` 工具 / `team_list` 命令的同一份载荷）。
///
/// # 为什么没有花名册与任务行
///
/// 这是**选队**用的列表，不是「某一个队的视图」：多带一列就是给「重启后重开自己的队」
/// 这件事多传一份用不上的数据（红线 4）。要看内容用 `team_id` 去拉 `team_status` /
/// `team_snapshot`。
#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TeamSummary {
    /// 团队 id（下一步的入口参数）。
    pub team_id: String,
    /// 用户可读名字。
    pub name: String,
    /// 团队状态（`active` / `closing` / `closed`）—— 面板据此决定「能重开」还是「只读」。
    pub state: TeamState,
    /// 团队根（归一化后的绝对路径）。
    pub project_path: std::path::PathBuf,
    /// 拥有这个团队**执行环境**的项目 id（与 `Team::project_id` 同源）。
    ///
    /// 侧栏靠它与 [`Self::workspace_worktree`] 把团队行挂到正确的单元下（单元身份由
    /// `WorkspaceSession { project_id, worktree_path }` 铸造 —— 红线 12：禁止用路径前缀猜归属）。
    ///
    /// **空串 = v16 之前的旧行**（那时环境只能靠路径前缀猜）：前端**不渲染**它，
    /// 与 `list_teams_scoped(Some(project))` 的过滤口径一致 —— 挂到哪都是猜。
    pub project_id: String,
    /// 团队所在的工作树（`Team::workspace_worktree`）；`None` = 主 checkout。
    ///
    /// 与 [`Self::project_id`] 合起来才是单元身份：同一个项目的主仓与多个工作树各有各的
    /// 团队，而它们分属不同的 Workspace 单元。
    pub workspace_worktree: Option<std::path::PathBuf>,
    /// 队长用哪个 CLI（面板显示「这个队是 claude-code 带的」）。
    pub lead_agent_id: String,
    /// 队长**成员行**的 id；`None` = 该队没有队长行（数据缺陷，不是「没有队长」这个正常状态）。
    ///
    /// 真相源是 `team_member.role == Lead`（经 `TeamManager::lead_member_id` 那一份读法）。
    /// 侧栏用它把「哪个成员是队长」与 live 会话的归属（`SessionAttribution::TeamMember`）
    /// 求交，从而认出**活着的队长会话** —— 会话层不存队长身份（红线 17：那会是一份会陈旧的副本）。
    pub lead_member_id: Option<String>,
    /// 建队时间（epoch 毫秒）。
    pub created_at: i64,
    /// 用户封存时刻；`None` = 未封存（团队可恢复）。
    pub sealed_at: Option<i64>,
    /// **成员数（不含队长，含已 `Offline` 的成员）**。
    ///
    /// 与 `TeamManager::member_count` **同源**（同一个数字也用于 `team_options` 的
    /// 「还能加几个」与 `team_spawn` 的上限判据）。刻意**不**在这里改成「只数活着的」：
    /// 那样同一个队会有两个不同的成员数（面板说 2、`team_options` 说 3），而偏差只在
    /// 「刚好卡在上限」时显形。离线的成员仍占名额 —— 那是上限判据的事实。
    pub member_count: u32,
    /// 板上任务总数。
    pub task_total: usize,
    /// 未终结的任务数（`pending`/`claimed`/`in_progress`/`awaiting_approval`/`proposed`）。
    pub task_open: usize,
    /// 已完成的任务数。
    pub task_done: usize,
}

/// 团队列表（`team_list` 的两条入口共用）：行 + 是否被 [`MAX_LISTED_TEAMS`] 截断。
#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TeamList {
    /// 最近的团队（`created_at` 倒序，同毫秒按 id 升序 —— 排序必须稳定，否则面板每次
    /// 重取都会换一个顺序）。
    pub teams: Vec<TeamSummary>,
    /// 是否还有更早的团队没被列出。
    pub truncated: bool,
}

/// 团队状态视图（`team_status` 工具回复 + 面板顶部摘要的同一份载荷）。
#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TeamStatusView {
    /// 团队 id。
    pub team_id: String,
    /// 团队状态。
    pub team_state: TeamState,
    /// **成员数（不含队长，含已 `Offline` 的成员）**。
    ///
    /// 与 [`TeamSummary::member_count`] **同源**（同一个 `TeamManager::member_count`：它也供
    /// `team_options` 的「还能加几个」与 `team_spawn` 的上限判据用）。
    ///
    /// # 为什么这里必须有它（而不是让调用方数 `members.len()`）
    ///
    /// 花名册**含队长**（队长也要在面板上被看见），所以 `members.len()` 恒比「成员数」大 1。
    /// 让前端自己减一，等于把「谁是队长」这条域规则搬到展示层 —— 而同一个队于是有了两个成员
    /// 数：头部（`members.length`）与团队清单行（`memberCount`）。判据：
    /// `the_two_faces_of_a_team_report_the_same_member_count`。
    pub member_count: u32,
    /// 成员花名册（六态徽标契约）。
    pub members: Vec<MemberStatusView>,
    /// 板上任务总数。
    pub task_total: usize,
    /// 未终结的任务数（`pending`/`claimed`/`in_progress`/`awaiting_approval`/`proposed`）。
    pub task_open: usize,
    /// 已完成的任务数。
    pub task_done: usize,
}

/// 团队快照（面板的数据源）：团队行 + 花名册 + 任务板列。
#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TeamSnapshot {
    /// 团队行（id / 名字 / 根 / 状态 / 队长信息）。
    pub team: Team,
    /// 花名册（与 `team_status` 同一份推导）。
    pub members: Vec<MemberStatusView>,
    /// 成员数（**后端口径**：不含队长、含已退出的成员）。
    ///
    /// 与 `TeamStatusView::member_count` / `TeamSummary::member_count` **同一个访问器**
    /// （`TeamManager::member_count`）：同一个队只有这一个成员数。面板头曾经数
    /// `members.len()`（含队长），于是列表行写 3、点进去写 4 —— 不是两个视角，是同一事实的两个答案。
    pub member_count: u32,
    /// 任务板列（至多 [`MAX_BOARD_TASKS`] 行）。
    pub tasks: Vec<TaskCard>,
    /// 任务行是否被 [`MAX_BOARD_TASKS`] 截断（面板据此显示「只显示前 N 个」）。
    pub tasks_truncated: bool,
}

/// `team_status` 的载荷（MCP 工具面）。
pub fn team_status_view(
    manager: &TeamManager,
    team_id: &str,
    sessions: &dyn MemberSessionLookup,
) -> Result<TeamStatusView, AppError> {
    let team = loaded_team(manager, team_id)?;
    let tasks = manager.tasks(team_id);
    let members = roster(manager, team_id, &tasks, now_millis(), sessions)?;
    Ok(TeamStatusView {
        team_id: team.id.clone(),
        team_state: team.state,
        // 与团队清单的 `memberCount` 同一个数（同一个访问器，不是各数一遍）。
        member_count: manager.member_count(&team.id),
        members,
        task_total: tasks.len(),
        task_open: tasks.iter().filter(|task| is_open(task.state)).count(),
        task_done: tasks
            .iter()
            .filter(|task| task.state == TeamTaskState::Done)
            .count(),
    })
}

/// 面板快照（本地 Tauri 入口）。
pub fn team_snapshot(
    manager: &TeamManager,
    team_id: &str,
    sessions: &dyn MemberSessionLookup,
) -> Result<TeamSnapshot, AppError> {
    let team = loaded_team(manager, team_id)?;
    let tasks = manager.tasks(team_id);
    let members = roster(manager, team_id, &tasks, now_millis(), sessions)?;
    Ok(TeamSnapshot {
        team,
        member_count: manager.member_count(team_id),
        members,
        tasks_truncated: tasks.len() > MAX_BOARD_TASKS,
        tasks: tasks
            .iter()
            .take(MAX_BOARD_TASKS)
            .map(TaskCard::from_task)
            .collect(),
    })
}

/// 这台机器上有哪些团队（`team_list` 工具 + `team_list` 命令的同一份推导）。
///
/// # 为什么必须存在
///
/// app 重启会把历史团队 hydrate 进 `TeamManager`（`load`），而在此之前没有任何读路径能
/// 列出它们 —— 用户看不见、也重不开自己的队。这不是「面板的便利功能」，是「团队是否
/// 还存在」这个问题的唯一答案。
///
/// # 不按团队过滤
///
/// 返回**全部**团队：它回答的是「这台机器上有哪些队」，而不是「我所在的那个队」。
/// 授权上它与 `team_status` 同列（只读；见 `authorize`）。
///
/// # 排序与截断
///
/// `created_at` 倒序（最近的队在最上面），同毫秒按 `id` 升序。截断到
/// 角色库列表：截到 [`MAX_LISTED_ROLES`] 并置 `truncated`（与 [`list_teams`] 同一纪律）。
///
/// 排序由 `TeamManager::list_roles` 保证（创建时间再按名字，稳定），这里不改序 ——
/// 截断取的是**最早创建**的前 N 条；超出部分面板可提示用户「只显示了前 200 个」。
#[must_use]
pub fn list_roles(manager: &TeamManager) -> RoleList {
    let roles = manager.list_roles();
    let truncated = roles.len() > MAX_LISTED_ROLES;
    RoleList {
        roles: roles.into_iter().take(MAX_LISTED_ROLES).collect(),
        truncated,
    }
}

/// [`MAX_LISTED_TEAMS`] 并置 `truncated`（不是分页：面板只需要「最近的那些」）。
#[must_use]
pub fn list_teams(manager: &TeamManager) -> TeamList {
    list_teams_scoped(manager, None)
}

/// 带可选项目过滤的清单（面板的本地入口按 `activeProjectId` 调；MCP 面传 `None`）。
///
/// 过滤在**截断之前**：先在全部团队上筛，再取最近 50 —— 反过来（先截断后筛）会让
/// 第 51 个之后属于本项目的团队永远消失。空 `project_id` 的行（v16 之前建的旧队）
/// 无法归属到任何项目，过滤时**排除** —— 「跟随项目」的语义就是只显示属于它的。
pub fn list_teams_scoped(manager: &TeamManager, project_id: Option<&str>) -> TeamList {
    let mut teams: Vec<Team> = manager.teams();
    if let Some(project) = project_id {
        teams.retain(|team| team.project_id == project);
    }
    teams.sort_by(|a, b| {
        b.created_at
            .cmp(&a.created_at)
            .then_with(|| a.id.cmp(&b.id))
    });
    let truncated = teams.len() > MAX_LISTED_TEAMS;
    let summaries = teams
        .iter()
        .take(MAX_LISTED_TEAMS)
        .map(|team| {
            // **计数**而不是「取回全部任务再数」：`list_teams` 是每次面板脉冲都会走的读路径，
            // 而 `tasks()` 会在锁内把整段任务行 clone 出来（红线 4 的时间维度）。同一个推导
            // （`is_terminal_task`）只放在库层一处。
            let counts = manager.task_counts(&team.id);
            TeamSummary {
                team_id: team.id.clone(),
                name: team.name.clone(),
                state: team.state,
                project_path: team.project_path.clone(),
                project_id: team.project_id.clone(),
                workspace_worktree: team.workspace_worktree.clone(),
                lead_agent_id: team.lead_agent_id.clone(),
                lead_member_id: manager.lead_member_id(&team.id),
                created_at: team.created_at,
                sealed_at: team.sealed_at,
                // 与 `team_options` / `team_spawn` 上限判据同一个数（见字段文档）。
                member_count: manager.member_count(&team.id),
                task_total: counts.total,
                task_open: counts.open,
                task_done: counts.done,
            }
        })
        .collect();
    TeamList {
        teams: summaries,
        truncated,
    }
}

/// 团队行；未知 id 一律 `NotFound`（可读信息里带 id —— 前端据此判断「团队被关了」还是「拉错了」）。
fn loaded_team(manager: &TeamManager, team_id: &str) -> Result<Team, AppError> {
    manager
        .team(team_id)
        .ok_or_else(|| AppError::NotFound(format!("team `{team_id}` is not loaded")))
}

/// 未终结的任务态（`task_open` 的判据）。
const fn is_open(state: TeamTaskState) -> bool {
    !matches!(
        state,
        TeamTaskState::Done | TeamTaskState::Failed | TeamTaskState::Blocked
    )
}
