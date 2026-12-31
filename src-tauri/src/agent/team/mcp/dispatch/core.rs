//! 调度核心 —— 线协议类型（[`ToolReply`]）、唯一生产入口（[`call_async`]）、
//! 工具路由（[`dispatch_tool`]）与「关闭中的写门禁」。
//!
//! 本文件是 `dispatch` 的**调度表**：[`ToolReply`] 定义回复形状，[`call_async`] 定义
//! 「翻译 → 授权 → 入参校验 → 委派」的固定顺序，[`dispatch_tool`] 是穷尽的逐工具分支。
//! 逐工具的入参解析在 [`super::validate`] / [`super::resolve`]，工具实现分别在
//! [`super::tools`] / [`super::tasks`] / [`super::wait`]，结果投影在 [`super::reply`]。
//!
//! 为什么生产入口只有一个：见 [`call_async`] 的文档（红线 3）。

use crate::agent::team::authorize::authorize;
use crate::agent::team::manager::TeamManager;
use crate::agent::team::mcp::schema::{self, spec_for, ToolName};
use crate::agent::team::options::TeamOptions;
use crate::agent::team::types::{AdmissionTier, TeamPrincipal, TeamState, TeamTask};
use crate::agent::team::view::{self, TeamStatusView};
use crate::agent::team::wait::WaitOutcome;
use crate::common::error::AppError;

use super::resolve::team_of;
use super::tasks::{claim, create, list, retry, update};
use super::tools::{close, options, send, spawn, status};
use super::wait::team_wait;

/// `task_create` 未指定 `lease_ttl` 时的默认租约（秒）—— 与 `TeamTask.lease_ttl` 的
/// 文档口径一致（30 分钟）。
pub const DEFAULT_LEASE_TTL_SECS: i64 = 1800;

/// `team_wait` 的 `timeout_s` 上限（秒，30 分钟）。
///
/// 上限存在的意义是「不让一个写错的 timeout 把队长钉死半小时以上」，超出就截到它，
/// **不报错**（见 [`wait_timeout`] 的注释）。
pub const WAIT_TIMEOUT_MAX_SECS: i64 = 1800;

/// 一次工具调用的结果。
///
/// 变体即「调用方接下来该干什么」：`MemberCreated` 需要起进程、`NeedsDelivery` 需要投递、
/// `Closed` 需要收尾 PTY，其余是纯数据。**没有 `Text(String)` 变体是刻意的** ——
/// 自由文本会立刻退化成 transcript 通道（红线 4）。
#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ToolReply {
    /// `team_status`：团队 + 成员 + 板摘要（恒定小载荷）。
    Status(TeamStatusView),
    /// `task_list`：板视图。
    Tasks(Vec<TeamTask>),
    /// `team_options`：这个队允许谁当成员 / 还能加几个 / 缺省值是什么（只读，无副作用）。
    ///
    /// 载荷与本地命令 `team_options` **同形同源**（`options::options_for`）：队长与面板
    /// 读到的是同一份推导，不是两份长得像的清单。
    Options(TeamOptions),
    /// `task_create` / `task_claim` / `task_update`：单个任务的最新态。
    Task(TeamTask),
    /// `team_spawn`：成员已落库，**待执行层起进程**（消费侧：`dispatch::effect_for` →
    /// `execution::apply_effect(Effect::StartMember)`）。
    ///
    /// 两相位与 `team_send → NeedsDelivery` 同构：本层不做任何进程副作用，
    /// 所以 PTY 起不来时成员是「已落库、可查询、可清理」的，而不是半生不死。
    ///
    /// # 为什么只有三个字段（执行参数不随回复走）
    ///
    /// 这条回复会进模型上下文（`tools/call` 的 `content[0].text`），所以它只应携带
    /// **收件人能行动的信息**：建出了谁（`member_id`）、它属于哪一档（`tier`）、
    /// 哪些能力没验过（`unverified`）。
    ///
    /// 执行层需要的东西（env / 注入方式 / 传输 / 旁路参数）**全部可以从已落库的行重新
    /// 推导**：`identity::member_env(team_id, member_id)` 由两个 id 算出，
    /// `admission_for(member.agent_id)` 给出注入方式与旁路参数，`member.approval_policy`
    /// 决定要不要追加。两个理由：
    ///
    /// 1. 把推导结果再传一遍 = 给同一件事实造第二个源（成员行改过之后，回复里的副本就错了）；
    /// 2. 同一个文件里已经写过「Schema 里多一个 dispatch 不读的参数，就是向模型声明一条
    ///    传了也没用的能力」—— **输出侧同理**：多一个接收方无法行动的字段，就是在邀请
    ///    模型去重放它。
    ///
    /// 机器判据：`member_row_carries_everything_the_executor_needs`。
    #[serde(rename_all = "camelCase")]
    MemberCreated {
        /// 成员 id（`{name}@{team}`）。
        ///
        /// **不含 token**：工具的返回值会进模型上下文，明文凭证不得经过模型。
        /// 凭证由端点的 `CredentialLedger::admit` 签发（与「让门认识它」同一动作），
        /// 随即交给执行层进启动参数 —— 全程不经过模型。
        member_id: String,
        /// 准入档位（由准入表推导，调用方不可声明）。
        tier: AdmissionTier,
        /// 未实测确认的点，原样回给队长（让他知道自己在用不确定的能力）。
        unverified: Vec<String>,
    },
    /// `team_send`：已通过全部校验，**待投递**（消费侧：`execution::apply_effect` →
    /// `MemberExecutor::deliver`，通道由执行层按成员的 `WorkerChannel` 选）。
    ///
    /// # 载荷是**投递文本**，不是发送者字段
    ///
    /// 接收方在 TUI 里只能看到一行文本，那行文本是它**唯一**的身份线索（没有发送者时，
    /// 队长收到 `1275` / `3775` 也分不清是谁在说话 —— 一次真实冒烟测试的现场）。所以发送者
    /// 身份必须进那一行字：本层（principal 在场）用
    /// [`crate::agent::team::delivery::delivery_text`] 把它拼好，执行层只负责把这段字节写进
    /// stdin。
    ///
    /// 因此 wire 上只有 `to` + `text`：**模型看到的是投递文本，不是发送者字段**。
    /// 一个 `from` 字段是模型无行动可做的执行参数（它既不能改也不能用），按
    /// 「执行参数不随工具回复走」的口径不该出现在这里 —— 同时它还会让「谁发的」在两个
    /// 地方各有一份（字段与正文里拼好的那一份），而两份迟早会不一致。
    #[serde(rename_all = "camelCase")]
    NeedsDelivery {
        /// 目标成员 id（队内）。
        to: String,
        /// **完整的投递文本**（`[team] {发送者}: {正文}`）—— 就是接收方会看到的那一行。
        text: String,
    },
    /// `team_close`：已校验的关闭目标（进程收尾与状态迁移由
    /// [`crate::agent::team::execution::apply_effect`] 的 `Close` 那一半完成）。
    ///
    /// # 字段都是一句话就能行动的信息（红线 14 的输出侧）
    ///
    /// | 字段 | 队长拿它做什么 |
    /// | --- | --- |
    /// | `member_id` | 单成员关闭时的目标；整队关闭时 `None` |
    /// | `members_closed` | 这次关闭涉及的成员（单成员 = 它自己；整队 = 待关列表）；成功返回时**就是刚刚被关掉的** |
    /// | `members_failed` | 失败面（成功返回时恒空：有失败就以错误结束）|
    /// | `team_state` | 关完之后团队在哪（`closing` = 还有成员没关掉；`closed` = 终态）|
    /// | `notes` | 诚实面：本期没兑现的东西（`graceful` / 保留的 worktree 路径）|
    ///
    /// `notes` 存在而不是静默：`graceful=true` **本期不会被真正兑现**（没有 shutdown 协议
    /// 可发），不说就等于让队长以为成员做过收尾。
    #[serde(rename_all = "camelCase")]
    Closed {
        /// 被关闭的团队。
        team_id: String,
        /// 单成员关闭的目标；整队关闭 = `None`。
        member_id: Option<String>,
        /// 本次确实关掉的成员（队长据此知道还剩谁）。
        members_closed: Vec<String>,
        /// 关不掉的成员与原因。
        ///
        /// **成功返回时恒为空**：有成员关不掉时整次调用以 `Err` 结束（错误文案逐个点名），
        /// 这个载荷根本不会到模型手里。它保留为失败面的形状 —— 逆命题：若哪天允许部分成功，
        /// 这个键已经在这里了。
        members_failed: Vec<(String, String)>,
        /// 团队当前状态（`closing` = 还有成员没关掉）。
        team_state: TeamState,
        /// 诚实面：`graceful` 本期是否真的被兑现（为什么不是），以及没有删除的目录。
        notes: Vec<String>,
    },
    /// `team_list`：这台机器上**全部**团队（不按队过滤，只读）。
    ///
    /// 载荷与本地命令 `team_list` 同形同源（[`crate::agent::team::view::list_teams`]）：
    /// 队长与面板读到的是同一份推导，不是两份长得像的清单。
    TeamList(crate::agent::team::view::TeamList),
    /// `team_wait`：Satisfied / Timeout / TargetGone 三结局之一（design §4.3）。
    ///
    /// 超时落在这里的 `Timeout` 而不是 `Err` —— 调用方拿到的是**现状**，不是失败。
    Wait(WaitOutcome),
}

/// 执行一次工具调用。
///
/// 顺序固定（顺序本身就是契约）：**翻译 → 授权 → 入参校验 → 委派**。
/// 授权在校验之前：未授权的主体不应该能通过错误信息探测团队内部状态
/// （例如用 `task_claim` 猜哪个 `task_id` 存在）。
///
/// # 为什么还有个 [`call_async`]，以及本函数为什么是 `#[cfg(test)]`
///
/// `team_wait` 必须**在工具调用内阻塞**（design §4.3：队长物理上无法边等边干活），
/// 而阻塞需要 `.await`；**且**所有写库工具必须进阻塞池（红线 3）。两条都由
/// [`call_async`] 兑现，所以**生产路径只有 `call_async` 一个入口**。
///
/// 本函数刻意只在测试期存在：留一个可在 async 上下文直接调的同步入口，等于给
/// 「把 SQLite 写回 tokio worker」留一道后门 —— 那正是红线 3 要防的。将来若真有同步
/// 调用方（如 stdio bridge 的同步分支），它应当**自己**在阻塞池里调 [`dispatch_tool`]。
/// 测试入口：成员一律「有活会话」（绝大多数工具语义与活性无关）。
///
/// 要测「没有活会话」的分支用 `call_with(..., &view::NoSessions, ...)` —— 明确写出
/// 来的那一行就是「本用例与活性有关」的标记。
#[cfg(test)]
pub(super) fn call(
    manager: &TeamManager,
    principal: &TeamPrincipal,
    wire: &str,
    args: &serde_json::Value,
) -> Result<ToolReply, AppError> {
    call_with(
        manager,
        principal,
        &crate::agent::team::fixtures::AllLiveSessions,
        wire,
        args,
    )
}

#[cfg(test)]
pub(super) fn call_with(
    manager: &TeamManager,
    principal: &TeamPrincipal,
    sessions: &dyn view::MemberSessionLookup,
    wire: &str,
    args: &serde_json::Value,
) -> Result<ToolReply, AppError> {
    let tool = resolve(wire)?;
    authorize(principal, tool)?;
    ensure_team_accepts(manager, principal, tool)?;
    dispatch_tool(manager, principal, sessions, tool, args)
}

/// 异步入口：与 [`call`] 共用**同一份**翻译、授权与入参校验，只多两条分支。
///
/// 两份授权实现会让「worker 能不能调 team_wait」出现两个答案，所以这里**不**复制
/// 任何判定 —— 它只把两格叉出去，其余一律回落到 [`dispatch_tool`]。
///
/// # 红线 3：这里是全链路**唯一**的异步边界
///
/// `rusqlite` 是阻塞 API，而 `tokio` worker 是稀缺共享资源（同批还跑 IPC / LSP / 终端）。
/// `TeamManager` 因此保持**同步**（它的模块文档写明「调用方负责把整次调用放进
/// `spawn_blocking`」），由本函数兑现那份契约：
///
/// - `team_wait`：等待循环只读内存快照、不碰 SQLite → 留在异步侧（阻塞它就等于阻塞
///   一个 worker 直到超时，那才是最坏形态）；
/// - 其余工具：**一律进阻塞池** —— 它们是唯一会写库的一类。
///
/// 把 `spawn_blocking` 摊到每个工具函数里会得到 8 个「别忘了」的点；收口在这里后，
/// 新增工具默认就是安全的（想不安全得主动绕开本函数）。
pub async fn call_async(
    runtime: &crate::common::runtime::AppRuntime,
    manager: &std::sync::Arc<TeamManager>,
    principal: &TeamPrincipal,
    sessions: std::sync::Arc<dyn view::MemberSessionLookup>,
    wire: &str,
    args: &serde_json::Value,
) -> Result<ToolReply, AppError> {
    let tool = resolve(wire)?;
    authorize(principal, tool)?;
    ensure_team_accepts(manager, principal, tool)?;
    match tool {
        ToolName::TeamWait => team_wait(manager, principal, args).await,
        other => {
            let manager = std::sync::Arc::clone(manager);
            let principal = principal.clone();
            // 读接口以 `Arc` 搬进阻塞池（`&dyn` 不是 `'static`）：它本身无状态、
            // 每次询问都现场读注册表，所以搬过去不会引入「两个时刻的两个答案」。
            let sessions = std::sync::Arc::clone(&sessions);
            let args = args.clone();
            runtime
                .spawn_blocking(move || {
                    dispatch_tool(&manager, &principal, sessions.as_ref(), other, &args)
                })
                .await
                .map_err(|err| {
                    AppError::Storage(format!(
                        "team tool dispatch panicked or was cancelled: {err}"
                    ))
                })?
        }
    }
}

/// wire 名 → [`ToolName`]；未知时列出已知工具名（模型据此自我纠正）。
fn resolve(wire: &str) -> Result<ToolName, AppError> {
    schema::lookup(wire).ok_or_else(|| {
        AppError::NotFound(format!(
            "unknown tool `{wire}`; known tools: {}",
            schema::known_wires()
        ))
    })
}

/// 逐工具的同步分支。
///
/// `match` 是穷尽的（不加 `_ =>`）：新增工具变体会在这里被追着处理 ——
/// 这正是 P2.4 加 `team_wait` 时发生的事。
fn dispatch_tool(
    manager: &TeamManager,
    principal: &TeamPrincipal,
    sessions: &dyn view::MemberSessionLookup,
    tool: ToolName,
    args: &serde_json::Value,
) -> Result<ToolReply, AppError> {
    match tool {
        ToolName::TeamStatus => status(manager, principal, sessions),
        ToolName::TeamList => Ok(ToolReply::TeamList(view::list_teams(manager))),
        ToolName::TeamOptions => options(manager, principal),
        ToolName::TeamSpawn => spawn(manager, principal, args),
        ToolName::TeamSend => send(manager, principal, sessions, args),
        ToolName::TaskCreate => create(manager, principal, args),
        ToolName::TaskClaim => claim(manager, principal, args),
        ToolName::TaskUpdate => update(manager, principal, args),
        ToolName::TaskRetry => retry(manager, principal, args),
        ToolName::TaskList => list(manager, principal, args),
        // 阻塞需要 `.await`：同步入口拿到它只能是编程错误（调用方选错了入口）。
        ToolName::TeamWait => Err(AppError::Unsupported(format!(
            "{} must be awaited; call `dispatch::call_async` instead of `dispatch::call`",
            spec_for(ToolName::TeamWait).wire
        ))),
        ToolName::TeamClose => close(manager, principal, args),
    }
}

// ═══════════════════════════════════════════════════════════════════
// 关闭中的写门禁（唯一的实现点）
// ═══════════════════════════════════════════════════════════════════

/// 团队处于 `closing` / `closed` 时**仍允许**的工具（其余一律 `Conflict`）。
///
/// # 为什么是一张表而不是在每个 handler 里判
///
/// 「哪些工具在关闭中还能调」是一条域规则（design 的 `open → closing → sealed` 状态机），
/// 而不是 11 个工具各自的巧合。写在表里还有一个直接收益：新增工具时它必须在**两种状态里**
/// 各被想一次 —— 否则新工具会静默地绕过整条状态机（表驱动测试守着这件事）。
///
/// - `team_close`：**必须**允许，否则一个关不干净的队永远关不了（重试路径）；
/// - `team_status` / `task_list` / `team_list`：只读，关完还要能查现状（面板的重开与归档
///   也靠它们）。
///
/// `sealed` 与 `closing` 用同一张表：`sealed` 只多一层「写操作已经不是 `Conflict` 而是
/// 无意义」的差别，而 `team_close` 本身对 `sealed` 是幂等的。
const ALLOWED_WHILE_CLOSING: [ToolName; 4] = [
    ToolName::TeamStatus,
    ToolName::TaskList,
    ToolName::TeamList,
    ToolName::TeamClose,
];

/// 非 `open` 的团队只接受 [`ALLOWED_WHILE_CLOSING`] 里的工具。
///
/// 错误里带上**当前状态**：队长看到 `closing` 就知道「有人在关队」，看到 `sealed` 就知道
/// 「这个队已经完了」—— 两者的下一步不同，把它们归成一句「不能写」会让模型去猜。
fn ensure_team_accepts(
    manager: &TeamManager,
    principal: &TeamPrincipal,
    tool: ToolName,
) -> Result<(), AppError> {
    if ALLOWED_WHILE_CLOSING.contains(&tool) {
        return Ok(());
    }
    let team = team_of(manager, &principal.team_id)?;
    if team.state == TeamState::Open {
        return Ok(());
    }
    Err(AppError::Conflict(format!(
        "team `{}` is {}; `{}` is not accepted in that state (allowed while closing/sealed: {})",
        team.id,
        team_state_text(team.state),
        spec_for(tool).wire,
        ALLOWED_WHILE_CLOSING
            .iter()
            .map(|allowed| spec_for(*allowed).wire)
            .collect::<Vec<_>>()
            .join(", "),
    )))
}

/// 状态的线上文本（与 serde 的 `snake_case` 口径一致，错误信息与载荷因此不漂移）。
const fn team_state_text(state: TeamState) -> &'static str {
    match state {
        TeamState::Open => "open",
        TeamState::Closing => "closing",
        TeamState::Sealed => "sealed",
    }
}
