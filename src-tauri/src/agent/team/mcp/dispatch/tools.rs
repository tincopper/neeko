//! 团队生命周期工具 —— `team_status` / `team_options` / `team_send` / `team_spawn` / `team_close`。
//!
//! 每个函数只做三件事：解析入参（[`super::validate`] / [`super::resolve`]）→ 调
//! `TeamManager` 或领域纯函数 → 把结果包成 [`ToolReply`] 的对应变体。状态迁移本身在
//! `manager` / `execution`，本层不写任何字节、不起任何进程。

use crate::agent::team::admission::{admission_for, refusal, tier_of};
use crate::agent::team::delivery;
use crate::agent::team::execution;
use crate::agent::team::manager::TeamManager;
use crate::agent::team::mcp::schema::{spec_for, ToolName};
use crate::agent::team::options::options_for;
use crate::agent::team::types::{
    MemberRole, MemberState, Persona, TeamMember, TeamPrincipal, WorkerChannel,
};
use crate::agent::team::view::{self, team_status_view};
use crate::common::error::AppError;
use crate::common::utils::time::now_millis;

use super::core::ToolReply;
use super::resolve::{
    member_of_team, resolve_persona, spawn_approval_policy, spawn_model, spawn_workspace, team_of,
};
use super::validate::{member_name, optional_str, required_str};

/// `team_status`：花名册 + 板摘要。
///
/// **载荷构造不在本层**：[`crate::agent::team::view::team_status_view`] 是唯一构造点，
/// 本地 Tauri 命令（`commands::team_snapshot`）用的是同一个函数。让 MCP 侧拥有一份构造，
/// 面板就会长出第二份 —— 而「租约剩余秒怎么算」这类推导漂移是静默的。
pub(super) fn status(
    manager: &TeamManager,
    principal: &TeamPrincipal,
    sessions: &dyn view::MemberSessionLookup,
) -> Result<ToolReply, AppError> {
    Ok(ToolReply::Status(team_status_view(
        manager,
        &principal.team_id,
        sessions,
    )?))
}

/// `team_options`：**读**这个队的可选项（池 / 上限 / 默认值）。
///
/// 只做三件事：读团队行 → 取花名册计数 → 调纯函数 [`options_for`]（红线 6 的同一条原则：
/// 入口层不自己推导）。视图构造因此只有一处，与面板那条命令共用。
///
/// 为什么队长需要它：过去它只能从**报错信息**里学到哪些 CLI 可用。让它在派活前就能读到
/// 「这个队允许谁 / 还能加几个 / 缺省是什么」，就不会把回合花在一次必然被拒的 `team_spawn` 上。
///
/// 未知团队 → `NotFound`：`TeamPrincipal` 是签发时真实存在过的凭证产物，走到这里说明
/// 团队行被删了（或 manager 的镜像与库不一致），那是真异常而不是「没权限」。
pub(super) fn options(
    manager: &TeamManager,
    principal: &TeamPrincipal,
) -> Result<ToolReply, AppError> {
    let team = team_of(manager, &principal.team_id)?;
    let member_count = manager.member_count(&principal.team_id);
    Ok(ToolReply::Options(options_for(&team, member_count)))
}

/// `team_send`：**只校验，不投递**。
///
/// 目标 `Awaiting`（在等人）一律 `target_blocked`，且返回前一行字节都不写
/// （design §4.3：往等待中的提示符写消息会把半行输入吃进去）。
pub(super) fn send(
    manager: &TeamManager,
    principal: &TeamPrincipal,
    sessions: &dyn view::MemberSessionLookup,
    args: &serde_json::Value,
) -> Result<ToolReply, AppError> {
    let wire = spec_for(ToolName::TeamSend).wire;
    let to = required_str(wire, args, "to")?;
    let message = required_str(wire, args, "message")?;
    // R4：正文超限在入口拒绝（前缀不占预算 —— 那是本层拼的）。拒绝文案指向共享区。
    delivery::ensure_message_fits(message)?;
    let target = member_of_team(manager, &principal.team_id, to)?;
    if target.state == MemberState::Awaiting {
        return Err(AppError::Conflict("target_blocked".into()));
    }
    // 没有活会话 ⇒ 这条消息**投不进去**。分开成一条明确的 `Conflict` 而不是让它
    // 掉进 `deliver` 的通道错误里：模型据此该做的事完全不同（先 `team_resume` 把它拉起来，
    // 而不是换通道或重试同一句话）。
    //
    // 与 `target.state == Awaiting` 同一类判据：**当下的状态不允许这个动作**，
    // 而两者都是「等一等/换个动作就好了」，所以都用 `Conflict`（不是 `Unsupported`：
    // 后者读起来是「这个通道永远不行」）。
    if sessions
        .live_terminal_of(&principal.team_id, &target.id)
        .is_none()
    {
        return Err(AppError::Conflict(format!(
            "target_offline: member `{}` has no live pty session, so nothing can be written to \
             its stdin; bring it back first (`team_resume` resumes the whole team from each \
             member's recorded native session id)",
            target.id
        )));
    }
    Ok(ToolReply::NeedsDelivery {
        to: target.id,
        // 发送者**是 principal**，不是入参：`team_send` 没有 `from` 参数（模型不得冒充队友）。
        // 拼进正文在这里做（principal 就在手边），而不是在执行层：执行层不该认识「谁是发送者」
        // 这个决定层的事实，它只该拿到「要写进 stdin 的那一行」。
        text: delivery::delivery_text(&principal.member_id, message),
    })
}

/// `team_spawn`：**准入 + 团队配置 + 落库**（起进程在 2.5b 的接线段）。
///
/// # 顺序即契约
///
/// 授权已由 [`call_async`] 先做（仅 Lead）→ 准入查表 → **团队池子** → **成员上限** →
/// 名字合法性 → 缺省值补全 → 落库（重名由 `add_member` 报）。先校验再落库很重要：
/// 拒绝路径上不能留下任何成员行（否则队长的花名册里会多出一个永远不会跑的名字，
/// 而「成员行 = 可查询状态」是本域对两相位设计的承诺）。判据：
/// `a_spawn_outside_the_team_pool_is_refused_with_the_pool` 与
/// `the_member_limit_is_enforced_and_the_lead_does_not_count`（两者都断言「被拒后库里没有
/// 新成员行」）。
///
/// # 团队配置从哪来（方案 C：三处同一份事实）
///
/// 池子 / 上限 / 默认值都存在 `team` 行上，`team_options` 与角色 preamble 读同一份
/// （[`options_for`]），这里读它做**校验与补全**：
///
/// | 配置项 | 这里怎么用 | 拒绝时说什么 |
/// | --- | --- | --- |
/// | `allowed_agent_ids` | `agent_id` 必须在**解析后**的池内 | 列出池子 + 指向 `team_options`（改配置的地方） |
/// | `max_members` | 已有成员数（不含队长）必须 `< max_members` | 带上限与当前数量 |
/// | `default_model` / `default_workspace` / `default_approval_policy` | 入参缺省时的来源 | —（填进成员行） |
///
/// 校验放在**写库之前**：成员行一旦落库就是「可查询状态」，被拒的请求不该污染它。
///
/// # 缺省值 ≠ 常量
///
/// `workspace` 的缺省**不是** `shared`、`approval_policy` 的缺省**不是** `queue`：
/// 它们都读团队列（`Team.default_*`）。硬编码一份在这里，就等于团队配置在 `team_spawn`
/// 这一侧被悄悄忽略 —— 而用户是在面板上配的，他没有任何办法发现它没生效。
///
/// # 为什么只允许 spawn worker
///
/// 队长是**已有会话**（`Team.lead_session_id`），不是 spawn 出来的。允许 spawn
/// 一个 lead 会造出第二个队长 —— 而授权矩阵里「Lead 全通」于是被复制了一份。
/// 换队长是另一件事（本期没有）。
///
/// # 返回值只描述「队长能行动的事」
///
/// 这里**不**把 env / 注入方式 / 传输 / 旁路参数算一遍塞进回复：那些是执行层的装配
/// 参数，全部可以从刚落库的成员行重新推导（见 [`ToolReply::MemberCreated`] 的文档）。
/// 判据：`member_row_carries_everything_the_executor_needs`。
pub(super) fn spawn(
    manager: &TeamManager,
    principal: &TeamPrincipal,
    args: &serde_json::Value,
) -> Result<ToolReply, AppError> {
    let wire = spec_for(ToolName::TeamSpawn).wire;
    let agent_id = required_str(wire, args, "agent_id")?.trim().to_owned();
    // 准入：**数据查表**（红线 15）。`None` = 不可作成员；`refusal` 给出可读理由
    // 与可用 id 清单，让队长能自己纠正。
    let admission =
        admission_for(&agent_id).ok_or_else(|| AppError::NotFound(refusal(&agent_id)))?;
    // C5：**建成员之前**就拒绝「起得来但用不了」的 CLI（无 MCP 面 / 注入档未实现）。
    // 放到执行层再拒会让成员先落库 —— 花名册里多一个永远不动的名字，而队长以为它已开工。
    //
    // 这里问的是**成员**判据（`launch_refusal`）：成员侧不需要 `prompt_argv`（它的第一条
    // 上下文可以由 `team_send` 带来），所以「不能当队长」不得在这里拒 —— 那就是另一条判据
    // （`lead_refusal`，只给 `plan_team` / `plan_member_spawn` 的 Lead 分支用）。
    if let Some(why) = admission.launch_refusal() {
        return Err(AppError::Unsupported(why));
    }

    // 团队配置：池 / 上限 / 默认值。团队行缺失是真异常（队长凭证是签发时真实存在过的
    // 产物），因此 `NotFound` 而不是「当作没限制」—— 后者会让一个被删掉的团队仍然可写。
    let team = team_of(manager, &principal.team_id)?;
    let member_count = manager.member_count(&principal.team_id);
    let options = options_for(&team, member_count);

    // 池子：**池外一律拒绝并列出池子**。静默接受一个池外的 CLI，等于让面板上的勾选
    // 失去意义；而只说「不行」不说「允许谁」，队长只能靠试 → 它会把回合花在枚举上。
    if !options
        .defaults
        .allowed_agent_ids
        .iter()
        .any(|allowed| allowed == &agent_id)
    {
        return Err(AppError::Conflict(format!(
            "agent `{agent_id}` is not an allowed member of team `{}`; allowed members: {}; \
             the pool is part of this team's configuration (read it with `{}`)",
            principal.team_id,
            options.defaults.allowed_agent_ids.join(", "),
            spec_for(ToolName::TeamOptions).wire,
        )));
    }

    // 上限：**不含队长**（队长不是 spawn 出来的，见下面的「为什么只允许 spawn worker」）。
    if options.defaults.remaining() == 0 {
        return Err(AppError::Conflict(format!(
            "team `{}` already has {} members and its limit is {}; close one with `{}` before \
             spawning another",
            principal.team_id,
            options.defaults.member_count,
            options.defaults.max_members,
            spec_for(ToolName::TeamClose).wire,
        )));
    }

    let name = member_name(wire, required_str(wire, args, "name")?)?;
    // persona：显式参数 > 团队缺省（`default_persona`）；名字必须在角色库里，
    // 未知 ⇒ `NotFound` 并列出可用名单（与池子拒绝同一模式：只说「不行」不说「有谁」，
    // 队长只能靠试）。解析成**快照**落到成员行 —— 之后角色库怎么改都不影响这个成员
    // 「带着什么文本被拉起来」（`team-domain.md` §2.2：执行参数从成员行推导）。
    let persona = resolve_persona(manager, wire, args, &team, &agent_id)?;
    // 三个缺省值的来源都是**团队列**（不是常量，见函数的「缺省值 ≠ 常量」）；
    // persona 的 `approval_policy` / `default_workspace` 插在「显式参数」与「团队缺省」
    // 之间 —— 它是用户给这个角色的预设，比团队泛用缺省更具体。
    let workspace = spawn_workspace(wire, args)?
        .or_else(|| persona.as_ref().and_then(|p| p.default_workspace.clone()))
        .unwrap_or_else(|| team.default_workspace.clone());
    let approval_policy = spawn_approval_policy(wire, args, &team, persona.as_ref())?;
    let model = spawn_model(wire, args, &team)?;

    let member_id = format!("{name}@{}", principal.team_id);
    let member = TeamMember {
        id: member_id.clone(),
        team_id: principal.team_id.clone(),
        name,
        role: MemberRole::Worker,
        agent_id,
        model,
        // `session_id` 是 Chat 成员的位置（design §7.4，本期恒 None）。
        session_id: None,
        sealed_at: None,
        workspace,
        // CLI 成员的唯一通道是 PTY（`WorkerChannel::CLI_MEMBER` 的文档记了为什么
        // 「有 MCP 面」不等于「能往它嘴里推消息」）。
        channel: WorkerChannel::CLI_MEMBER,
        result_channel: admission.result_channel(),
        tier: tier_of(admission),
        approval_policy,
        mcp_injection: admission.mcp_injection,
        last_seq: 0,
        state: MemberState::Spawned,
        // 空 hash ⇒ **不可认证**：凭证由执行层调 `issue_token` 取一次，
        // 明文因此永远不经过模型上下文（见 `ToolReply::MemberCreated` 的文档）。
        token_hash: String::new(),
        joined_at: now_millis(),
        persona: persona.map(|p| Persona {
            name: p.name,
            preamble: p.preamble,
        }),
        // 原生会话 id 由观察者从 hook 事件记录（首次见到即写）。
        agent_session_id: None,
    };
    // 人数护栏：只为板上**已指派的**成员起进程。
    //
    // 放在所有既有参数校验之后、`add_member` 之前：池子 / 上限 / 名字 / persona / workspace
    // 等既有拒绝路径的错误类别不会被这一步抢先改写（15 条参数校验用例靠这个顺序守住）。
    //
    // 为什么是结构护栏而不是只改 preamble：preamble 是给模型看的提示词，模型可以不遵守；
    // 而「2 个任务只起 2 位成员」是板上事实能判定的 —— 未终结任务的 assignee 集合就是
    // 允许起的人数上界。现场事故（4 个 CLI 全起、assignee 全空）正是只靠提示词的后果。
    if !manager.has_open_assignment(&principal.team_id, &member_id) {
        return Err(AppError::Conflict(format!(
            "member `{member_id}` has no open task assigned to it. Staff to the plan: every \
             task created with `{}` MUST name `assignee`, and spawn exactly those distinct \
             assignees (one member per task) — the CLI pool is a menu, not a roster to fill. \
             Create the task first with `assignee=\"{member_id}\"`, then spawn this member.",
            spec_for(ToolName::TaskCreate).wire
        )));
    }

    // 重名 / 团队不存在都由 `add_member` 报（成员 id 唯一性只在一处裁决）。
    manager.add_member(member)?;

    Ok(ToolReply::MemberCreated {
        member_id,
        tier: tier_of(admission),
        unverified: admission
            .unverified
            .iter()
            .map(|note| (*note).to_owned())
            .collect(),
    })
}

/// `team_close`：关闭目标与状态的**决策部分**（队长）。
///
/// # 两相位（design §7.1）
///
/// 本层只决定「关谁」并把团队推到正确的状态（整队关闭时先 `open → closing`），
/// **进程副作用与成员归档不做** —— 它们在
/// [`crate::agent::team::execution::apply_effect`] 里，那里才有 `MemberExecutor` 与
/// 状态迁移的成套动作。两个理由：① 本层必须能单测（不需要 `AppHandle`）；
/// ② 「先 close PTY，再归档成员」的顺序只能由一个地方拥有。
///
/// # 两种形态
///
/// | 入参 | 含义 | 本层做的状态迁移 |
/// | --- | --- | --- |
/// | `member_id` 有值 | 关**一个**成员（不能是队长：关队长 = 关队） | 无（归档在执行层）|
/// | `member_id` 缺省 | 关**整队** → `open → closing`，返回待关的成员列表 | `begin_team_close` |
///
/// # `graceful`：本期不兑现（红线 14）
///
/// 缺省 `true` 意味着「先给它一次收尾机会」，而**本期没有可发的 shutdown 协议**
/// （`Pty` 只有字节流，没有消息边界）。所以 `true` 与 `false` 的行为完全相同，区别只在于：
/// ① 审计多一条 `close_request`（`graceful=true`）；② 返回里`notes` **明说没兑现**。
/// 假装做过比不做更坏：队长会以为成员收到过收尾信号，从而不去查它到底停在哪。
pub(super) fn close(
    manager: &TeamManager,
    principal: &TeamPrincipal,
    args: &serde_json::Value,
) -> Result<ToolReply, AppError> {
    let wire = spec_for(ToolName::TeamClose).wire;
    if args.get("graceful").is_some_and(|v| !v.is_boolean()) {
        return Err(AppError::InvalidInput(format!(
            "`graceful` for {wire} must be a boolean"
        )));
    }
    // 缺省 `true`：协商式是**预设**，直接拔电源是显式选择。
    let graceful = args
        .get("graceful")
        .and_then(serde_json::Value::as_bool)
        .unwrap_or(true);
    let member_id = optional_str(wire, args, "member_id")?;
    // 决策（校验 + 状态迁移 + 审计 + 诚实面）在 `execution::plan_close`：**本地面板命令走
    // 同一个函数**（它没有 principal）。这里只负责「按线协议解析入参」与「谁在调」。
    let plan = execution::plan_close(
        manager,
        &principal.team_id,
        member_id.map(str::trim),
        graceful,
        now_millis(),
    )?;
    // 计划是**领域**类型；把它翻译成线协议载荷是本层的职责（见 [`effect_for`] 的另一半）。
    Ok(closed_reply(&plan))
}

/// [`execution::ClosePlan`] → 决定层的 `Closed` 载荷。
///
/// 这是「决定层能说的话」：`members_closed` 是**待关列表**（还没关），`team_state` 是团队
/// **此刻**的状态（整队关闭刚被推成 `closing`）。执行之后的事实由
/// [`crate::agent::team::execution::CloseOutcome`] + [`reply_for`] 给出。
fn closed_reply(plan: &execution::ClosePlan) -> ToolReply {
    ToolReply::Closed {
        team_id: plan.team_id.clone(),
        member_id: plan.member_id.clone(),
        members_closed: plan.targets.clone(),
        members_failed: Vec::new(),
        team_state: plan.team_state,
        notes: plan.notes.clone(),
    }
}
