//! 成员花名册与成员详情：成员行投影、运行态端口、租约剩余秒与事件流上界。

use super::board::MAX_BOARD_TASKS;
use super::task::{event_view, MemberEventView, TaskCard};
use crate::agent::team::manager::TeamManager;
use crate::agent::team::types::{
    AdmissionTier, DoneVerification, MemberRole, MemberState, TeamMember, TeamTask, TeamTaskState,
    WorkerChannel, Workspace,
};
use crate::common::error::AppError;
use crate::common::utils::time::now_millis;

/// 成员详情里事件流的上界（[`MemberDetail::events`] 至多这么多条）。
///
/// 事件表**只追加**：一个队跑久了会上万条（一次派活就写 `claim` + `update` 两条）。
/// 抽屉开着时每秒都在重取（租约走动靠前端定时器，脉冲靠后端的每次写），所以这条读路径
/// 必须**在 SQL 里就有上界**，而不是「读全量再截」—— 后者正是红线 4 的时间维度破法。
///
/// 50 条的选法：一屏抽屉只看得到十几条，用户要翻更早的应该去审计（库里的 `team_event`
/// 才是全量），而不是让每次脉冲刷新都搬一遍整部历史。
pub const MAX_MEMBER_EVENTS: usize = 50;

/// 花名册一行：**身份 + 状态 + 它能被打开的那个终端** —— 不含任何正文。
///
/// [`Self::verification`] 是 AC2 的判据：「成员说完了（`Idle`）但任务仍 `in_progress`」与
/// 「成员声明做完了」在花名册上必须可区分（`idle` + `unverified` ⇔ 「空闲 ⚠ 未声明」）。
/// 只给 `state` 是不够的 —— 两者都可能落在 `idle`。
///
/// # 为什么带上 `terminal_id` / `agent_id` / `workspace` / `channel` / `tier`
///
/// 面板要能回答三件事：**「这是谁」**（`agent_id` + `tier` 决定能力边界）、**「它在哪干活」**
/// （`workspace`）、**「我怎么看它」**（`terminal_id`）。
///
/// 前两件是花名册的 chip，第三件是「点一下打开成员终端」的**唯一**凭据：成员是 Neeko 起的
/// PTY（§7.1），会话 id 只在团队域里，前端不可能自己推出来（红线 12：不许从路径/名字拼）。
/// 少了它，成员进程虽然在跑，用户却只能看见队长 —— 那正是「看着一队 agent 干活」的反面。
///
/// 这五项都是**恒定小字段**（id / 枚举 / 一个可选路径），没有摘要、没有正文（红线 4）。
#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MemberStatusView {
    /// 成员 id。
    pub member_id: String,
    /// 用户可读名字。
    pub name: String,
    /// 角色。
    pub role: MemberRole,
    /// 六态之一。
    pub state: MemberState,
    /// 取证水位线：`verified` = 有 L2 显式声明背书；`unverified` = 只有 L1 回合信号。
    pub verification: DoneVerification,
    /// 手上在飞任务的租约剩余秒（无在飞任务 = `None`，已超时 = `Some(0)`）。
    pub lease_remaining_secs: Option<i64>,
    /// 这个成员跑的是哪个 CLI（`AgentConfig.id`）—— 花名册上的第一枚 chip。
    pub agent_id: String,
    /// 它那个 PTY 的**运行态**（`live` + 活着的会话 id）。
    ///
    /// **这是「打开成员终端」的唯一入口凭据**，且它来自终端的读接口而不是成员行：
    /// 成员行不存句柄，所以「面板显示可点、点下去必失败」这种僵尸状态在类型上就不存在。
    /// `live == false` 时前端走「恢复 / 查看记录 / 置灰」三态（`openTerminalAction`）。
    pub session: LiveSession,
    /// 它在哪个工作区干活（共享团队根 / 独立 worktree / 只读）。
    pub workspace: Workspace,
    /// CLI 的**原生会话 id**（`conversation` 域用它拼 `agent_id:native_id`）。
    ///
    /// 前端据此在成员**退出后**仍能打开历史 transcript：`session.live == false`，
    /// 但会话记录还在磁盘上，这两件事不是一回事。
    pub agent_session_id: Option<String>,
    /// 用户是否封存了这个成员（`false` = 未封存，§可恢复）。
    ///
    /// 与 `state` 是两个维度：`state` 是运行态（重启后归位成 `offline`），
    /// `sealed` 是用户意图（只有用户动作能写）。
    pub sealed: bool,
    /// 这个成员**还回不回来**：有原生会话 id，且它的 CLI 有原生续接形态。
    ///
    /// 派生字段（不是落库列）：`agent_session_id` 来自成员行，形态来自会话域的适配器
    /// （[`crate::conversation::adapters::resume_argv_for`]，传空 `project_path` —— 这里只问
    /// `is_some()`，真正拼 argv 的是执行层）。封存成员恒为可看历史而不可恢复，所以前端
    /// 还要看 `sealed`。
    ///
    /// 三态判据的落点（前端 `openTerminalAction`）：
    ///
    /// | `session.live` | `resumable` | `sealed` | 动作 |
    /// | --- | --- | --- | --- |
    /// | `true` | — | — | 打开会话 |
    /// | `false` | `true` | `false` | 恢复（接管一个新进程） |
    /// | `false` | `false` | — | 查看记录（只读历史）/ 置灰 |
    pub resumable: bool,
    /// 人设名（spawn 时刻从角色库快照到成员行上的；`None` = 无人设）。
    ///
    /// 只有名字，不携带正文 —— 正文已经进了那个成员的 argv，面板不需要再读它。
    pub persona: Option<String>,
    /// 怎么**发**消息给它（CLI 成员恒为 `Pty`，见 design §4.4）。
    pub channel: WorkerChannel,
    /// 准入档位（A/B/C）—— 能力缺口的唯一出处（红线 14）。
    pub tier: AdmissionTier,
}

/// 成员详情的载荷（`team_member_detail`，**点开一个成员才拉**）。
///
/// # 为什么不是「快照里多带一份」
///
/// 花名册是**每行恒定小字段**（[`MemberStatusView`]），而这里有任务行 + 50 条事件：
/// 放进快照就是「每次脉冲刷新都搬一遍全部成员的全部事件」（红线 4 的时间维度）。
/// 只在抽屉打开时拉一次，关掉就不再有读请求。
///
/// # `awaiting_approval` 是 `tasks` 的子集（不是第二份推导）
///
/// AC5 的待批队列：`state == awaiting_approval` 且 `owner == 该成员`。它单独成字段是
/// **因为它在 UI 上置顶**，而不是因为它的判据与 `tasks` 不同 —— 两者由同一遍过滤产出，
/// 前端不得自己从 `tasks` 里筛（那样一旦抽屉折叠了「当前任务」块，待批块就会静默消失）。
#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MemberDetail {
    /// 花名册的**同一行**（复用 [`member_status_view`]，不是第二份花名册推导）。
    pub member: MemberStatusView,
    /// 该成员在飞的任务 + 它最近完成的任务（至多 [`MAX_BOARD_TASKS`] 行）。
    pub tasks: Vec<TaskCard>,
    /// `tasks` 是否被 [`MAX_BOARD_TASKS`] 截断（抽屉据此说「只显示前 N 条」）。
    pub tasks_truncated: bool,
    /// AC5 待批队列（`tasks` 里 `state == awaiting_approval` 的那几行）。
    pub awaiting_approval: Vec<TaskCard>,
    /// 最近 [`MAX_MEMBER_EVENTS`] 条审计（最新在前）。
    pub events: Vec<MemberEventView>,
    /// 是否还有更早的事件没被列出。
    pub events_truncated: bool,
}

/// 单个成员详情（抽屉的数据源）：花名册行 + 任务 + 待批队列 + 最近事件。
///
/// # 成员属于哪个队由**行自己**回答
///
/// 命令签名只有 `member_id`（成员 id 自带 `@{team}` 后缀，但这里**不拆字符串** —— 红线 12：
/// 身份不从字符串反解）。团队归属是 `team_member.team_id` 那一列的事实，直接用。
/// 所以「成员属于别的队」不需要调用方判：它的任务/事件自然只能从自己的队里读。
///
/// # 读路径的两半：内存 + 库
///
/// 任务走 `TeamManager` 的内存镜像（与快照同一份真相，存量小），事件走**库**的
/// [`crate::agent::team::store::TeamStore::member_events`]（只追加，必须 SQL 有界）。
/// 所以本函数会读库 —— 调用方必须在阻塞池里调（红线 3，见 `commands::team_member_detail`）。
///
/// # 已知缺口：「最近完成」没有时间列
///
/// `team_task` 没有 `completed_at`（完成时间只存在审计的 `update` 事件里），所以已完成那一段
/// 只能按 `claimed_at` 倒序近似。同一个成员的两个任务起租时间相同时按 id 升序兜底 ——
/// 排序必须**稳定**，否则每次脉冲重取都会换一遍行序。
pub fn member_detail(
    manager: &TeamManager,
    member_id: &str,
    sessions: &dyn MemberSessionLookup,
) -> Result<MemberDetail, AppError> {
    let member = manager
        .member(member_id)
        .ok_or_else(|| AppError::NotFound(format!("member `{member_id}` is not loaded")))?;
    let tasks = manager.tasks(&member.team_id);
    let now = now_millis();
    let row = member_status_view(manager, member.clone(), &tasks, now, sessions);

    // 「在飞」+「已完成」：花名册只回答「手上有什么在飞」，详情要能回答「刚干完什么」。
    let (mut active, mut done): (Vec<TaskCard>, Vec<TaskCard>) = tasks
        .iter()
        .filter(|task| task.owner.as_deref() == Some(member_id))
        .filter(|task| task.state.is_active() || task.state == TeamTaskState::Done)
        .map(TaskCard::from_task)
        .partition(|task| task.state.is_active());
    active.sort_by(|a, b| a.id.cmp(&b.id));
    // 已完成那一段：`claimed_at` 倒序（`None` 自然排在最后），同毫秒按 id 升序兜底。
    done.sort_by(|a, b| {
        b.claimed_at
            .cmp(&a.claimed_at)
            .then_with(|| a.id.cmp(&b.id))
    });

    let tasks_truncated = active.len() + done.len() > MAX_BOARD_TASKS;
    let mut bounded: Vec<TaskCard> = active.into_iter().chain(done).collect();
    bounded.truncate(MAX_BOARD_TASKS);
    // AC5 待批队列：从**截断之后**的 `tasks` 里筛。它自己的文档说「是 `tasks` 的子集」，而
    // 截断前筛会在「> 200 个在飞任务」时产出 `tasks` 里根本没有的卡片 —— 抽屉顶部于是出现
    // 一个点不开的待批项（面板拿 id 去拉详情只会得到 `NotFound`）。判据：
    // `the_approval_queue_is_a_subset_of_the_listed_tasks`。
    let awaiting_approval: Vec<TaskCard> = bounded
        .iter()
        .filter(|task| task.state == TeamTaskState::AwaitingApproval)
        .cloned()
        .collect();

    let (records, events_truncated) =
        manager
            .store()
            .member_events(&member.team_id, member_id, MAX_MEMBER_EVENTS)?;
    let events = records.into_iter().map(event_view).collect();

    Ok(MemberDetail {
        member: row,
        tasks_truncated,
        tasks: bounded,
        awaiting_approval,
        events,
        events_truncated,
    })
}

/// 花名册：成员行（库）+ 取证（内存）+ 租约剩余秒（由板上在飞任务推导）。
///
/// 成员行走库读（`TeamManager` 只暴露 `member(member_id)`，全量列在 `store` 上）；
/// 取证走内存（它刻意不落库，见 `TeamManager::derive_verification` 的文档）。
pub(super) fn roster(
    manager: &TeamManager,
    team_id: &str,
    tasks: &[TeamTask],
    now: i64,
    sessions: &dyn MemberSessionLookup,
) -> Result<Vec<MemberStatusView>, AppError> {
    let mut members = manager.store().list_members(team_id)?;
    members.sort_by(|a, b| a.id.cmp(&b.id));
    Ok(members
        .into_iter()
        .map(|member| member_status_view(manager, member, tasks, now, sessions))
        .collect())
}

/// 花名册一行需要的**运行态事实**：这个成员此刻有没有进程。
///
/// # 为什么它是注入的端口，而不是团队行上的一列
///
/// 进程句柄的生命期是**进程期**，而成员行是**跨重启**的身份。把句柄存在身份行上，
/// 重启后它就是一条僵尸值：面板显示「可点」、点下去必失败（事故形态见
/// `.trellis/tasks/11-11-team-session-resume/`）。所以团队域不持有它 ——
/// 要问就问拥有它的域（红线 17）。
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct MemberSession {
    /// 此刻真的有进程的那个 PTY 会话 id；`None` = 没有进程。
    pub terminal_id: Option<String>,
}

impl MemberSession {
    /// 有没有进程（判据只有一处：`terminal_id` 是否为空）。
    #[must_use]
    pub const fn is_live(&self) -> bool {
        self.terminal_id.is_some()
    }
}

/// 成员会话的**读接口**（生产实现由组合根装配 `live_sessions::Registry`）。
///
/// 只回答一件事：这名成员此刻有没有活的 PTY。可恢复性不在这里 —— 它由成员行上的
/// `agent_session_id` 与 `sealed_at` 回答，那是团队域自己的数据。
pub trait MemberSessionLookup: Send + Sync {
    /// 该成员此刻**真的有进程**的 PTY 会话 id；`None` = 没有。
    fn live_terminal_of(&self, team_id: &str, member_id: &str) -> Option<String>;
}

/// 没有活会话的零实现：测试、无 GUI、以及注册表未接线的环境。
///
/// 它让「问不到 = 没有进程」成为**安全方向**：错的只是「以为不在跑」，不会推出一个死句柄。
pub struct NoSessions;

impl MemberSessionLookup for NoSessions {
    fn live_terminal_of(&self, _team_id: &str, _member_id: &str) -> Option<String> {
        None
    }
}

/// 花名册一行里的运行态（由 [`MemberSessionLookup`] 查询得到，不落库）。
#[derive(Clone, Debug, Default, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LiveSession {
    /// 此刻真的有进程。
    pub live: bool,
    /// 活着的 PTY 会话 id（`live == false` 恒为 `None`）。
    pub terminal_id: Option<String>,
}

/// 花名册**一行**的构造（全仓唯一）。
///
/// 两处消费者：全量花名册（[`roster`]）与成员详情（[`member_detail`]）。分成两份推导的话，
/// 同一个人在花名册与抽屉里会得到「两种租约剩余秒」/「两种取证水位线」—— 而这类偏差只在
/// 数字不对的时候才被发现。
fn member_status_view(
    manager: &TeamManager,
    member: TeamMember,
    tasks: &[TeamTask],
    now: i64,
    sessions: &dyn MemberSessionLookup,
) -> MemberStatusView {
    // 活性只问拥有它的域（红线 17）；成员行上没有可陈旧的句柄副本。
    let session = MemberSession {
        terminal_id: sessions.live_terminal_of(&member.team_id, &member.id),
    };
    // 「还回不回来」是**派生**字段：原生 id 在成员行上，续接形态在会话域的适配器里
    // （红线 15：per-CLI 事实只活在那里）。传空 `project_path` 是刻意的 —— 这里只问
    // `is_some()`（能不能续），真正拼 argv（可能需要工程路径）的是执行层。
    let resumable = member.agent_session_id.as_deref().is_some_and(|native| {
        crate::conversation::adapters::resume_argv_for(&member.agent_id, native, "").is_some()
    });
    MemberStatusView {
        lease_remaining_secs: lease_remaining_secs(tasks, &member.id, now),
        // 取证缺失（内存里没有该行）= 未声明。`Verified` 只能由显式声明写出来，
        // 所以缺省取 `Unverified` 是唯一不会「凭空宣布做完」的方向。
        verification: manager
            .verification(&member.id)
            .unwrap_or(DoneVerification::Unverified),
        agent_id: member.agent_id.clone(),
        session: LiveSession {
            live: session.is_live(),
            terminal_id: session.terminal_id,
        },
        workspace: member.workspace.clone(),
        agent_session_id: member.agent_session_id.clone(),
        sealed: member.sealed_at.is_some(),
        resumable,
        persona: member.persona.as_ref().map(|p| p.name.clone()),
        channel: member.channel,
        tier: member.tier,
        member_id: member.id,
        name: member.name,
        role: member.role,
        state: member.state,
    }
}

/// 成员手上在飞任务的租约剩余秒。
///
/// `None` = 没有在飞任务（不是 0）；`Some(0)` = 已超时但尚未被回收 —— 两者在 UI 上
/// 必须可区分（一个是在干活，一个是该回收了）。
fn lease_remaining_secs(tasks: &[TeamTask], member_id: &str, now: i64) -> Option<i64> {
    let task = tasks
        .iter()
        .find(|task| task.owner.as_deref() == Some(member_id) && task.state.is_active())?;
    let claimed_at = task.claimed_at?;
    let deadline = claimed_at.saturating_add(task.lease_ttl.saturating_mul(1000));
    Some(deadline.saturating_sub(now).max(0) / 1000)
}
