//! 成员实体、运行态、角色与能力/审批策略。

use serde::{Deserialize, Serialize};

use super::team::Workspace;

/// 一名团队成员。
///
/// `id` 形如 `{name}@{team}`：团队内唯一，**落库前已 sanitize**（本层不 sanitize，
/// 它是写入方的责任 —— 见 `manager`）。
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TeamMember {
    /// 成员 id（`{name}@{team}`）。
    pub id: String,
    /// 所属团队。
    pub team_id: String,
    /// 用户可读名字。
    pub name: String,
    /// 队长 / 成员（决定授权矩阵，design §3.2）。
    pub role: MemberRole,
    /// 复用的 `AgentConfig.id`。
    pub agent_id: String,
    /// 模型覆盖；`None` = 用该 agent 的默认。
    pub model: Option<String>,
    /// 预留：接 Chat 成员时才用（design §7.4）。本期恒 `None`。
    pub session_id: Option<String>,
    /// CLI 的**原生会话 id**（hook 上报的 `agent_session_id`）。
    ///
    /// 这就是「这名成员正在哪个对话里」这条**身份绑定** —— 全仓唯一持有者：会话域的
    /// 条目随进程自然退出被整行删除（`live_sessions::wiring::pty::on_exit`），缓存由磁盘
    /// 重建且不认成员，所以它不在这里就没人有（红线 17 的反面用例：**唯一副本**）。
    ///
    /// 观察者从**任意** hook 事件记录（不再按事件键门控 —— 门控会让「只发过
    /// `session_started` 的队长」永远没有身份）。值可以变：成员 cold-start 出一个新会话时
    /// 绑定跟着走，`--resume` 续接时保持原值。
    #[serde(default)]
    pub agent_session_id: Option<String>,
    /// 成员的 cwd（`Shared` = 团队根，`Worktree{path}` = 独立 worktree）。
    pub workspace: Workspace,
    /// 怎么**发**消息给它。
    pub channel: WorkerChannel,
    /// 它怎么**报**结果 —— 与 `channel` 刻意分开（design §4.4）。
    pub result_channel: ResultChannel,
    /// 准入档位，由 `team_spawn` 依实测能力推导，**调用方不可声明**（design §4.4）。
    pub tier: AdmissionTier,
    /// 审批策略。
    pub approval_policy: ApprovalPolicy,
    /// MCP 配置的注入方式（P0 实测得出，design §5.5）。
    pub mcp_injection: McpInjection,
    /// 上报单调性水位线（design §7.2 的 `seq` 去重；消费在 P1.5）。
    pub last_seq: u64,
    /// 成员状态。
    pub state: MemberState,
    /// token 的 sha256；**只存 hash，不存明文**（design §3.1）。
    pub token_hash: String,
    /// 入队时间（epoch 毫秒）。
    pub joined_at: i64,
    /// 人设快照（spawn 那一刻从角色库解析并落行；`None` = 无人设）。
    ///
    /// 快照而不是引用：preamble 文本在 spawn 时进 argv，之后角色库怎么改都不影响
    /// 这个成员「是带着什么文本被拉起来的」——那是可复现的事实。名字用于花名册
    /// 展示与审计；正文由执行层拼进角色 preamble（`identity::with_persona`）。
    #[serde(default)]
    pub persona: Option<Persona>,
    /// 封存时刻（epoch 毫秒）；`None` = 未封存。
    ///
    /// # 为什么它是独立字段而不是 `MemberState::Sealed`
    ///
    /// 运行态（`MemberState`）与用户意图是两个维度：`state` 回答「进程在干什么」
    /// （一律可由现实推导，重启后归位成 `Offline`），`sealed_at` 回答「用户关掉了它」。
    /// 把它们挤进同一个枚举的后果：重启归位会把「用户封存过」这件事擦掉，于是已封存的
    /// 成员又变成可恢复的 —— 那正是本任务要消灭的一类错误。
    #[serde(default)]
    pub sealed_at: Option<i64>,
}

/// 成员的人设快照（[`TeamMember::persona`]）。
///
/// 与 [`MemberRole`] 严格分开：`MemberRole(Lead | Worker)` 是**授权矩阵**的唯一输入
/// 维度（design §3.2），persona 是「这个成员怎么干活」的文本包 —— 它永远不能改变
/// 授权判定，所以它是成员行上的**数据**，不是一个角色变体。
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Persona {
    /// 角色名（角色库 [`super::RolePreset::name`] 在 spawn 时刻的快照）。
    pub name: String,
    /// 人设正文（进 argv 的那段文本；长度上限 = [`crate::agent::team::identity::preamble::MAX_PERSONA_CHARS`]）。
    pub preamble: String,
}

/// 成员角色。决定授权矩阵（design §3.2）。
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MemberRole {
    /// 队长：可 spawn / close / create / force_done。
    Lead,
    /// 成员：只能 claim / update 自有任务 / propose。
    Worker,
}

/// 一名已认证的调用主体 —— token 解析的产物（design §3.1）。
///
/// 与 [`TeamMember`] 的区别：这是**认证结果**，不是持久化实体。它只带授权判定需要的
/// 五列（谁 / 哪个队 / 角色 / 怎么发 / 准入档），刻意**不含** `token_hash` ——
/// 把 hash 带进调用链只会给「顺手比较一下」制造机会，而比对的唯一落点是
/// `server/gate.rs`（进程内 `ct_eq` 调用点 = 1）。
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TeamPrincipal {
    /// 所属团队。
    pub team_id: String,
    /// 成员 id（`{name}@{team}`）。
    pub member_id: String,
    /// 角色 —— 授权矩阵的唯一输入维度。
    pub role: MemberRole,
    /// 怎么给它**发**消息（copy 自 `TeamMember.channel`，签发时取自权威行）。
    pub channel: WorkerChannel,
    /// 准入档位（copy 自 `TeamMember.tier`）。
    pub tier: AdmissionTier,
}

/// 成员状态 —— 纯**运行态**：它只能描述「进程/回合现在在哪一步」。
///
/// 用户意图（封存）**不在**这里，它在 [`TeamMember::sealed_at`]：两者维度不同，
/// 混进一个枚举会让「重启归位」把用户的决定擦掉。
///
/// # `Offline` 是投影，不是动作
///
/// 进程不可能跨重启存活，所以 app 启动时每个成员的运行态都是 `Offline`（`boot::reconcile`
/// 统一写入）。同理，一个 `Offline` 成员被 `team_resume` 重新起进程后回到 `Running`。
/// 旧名 `Dead` 把「进程没了」与「用户关掉了它」压进一个词，而这两件事在恢复语义上相反。
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MemberState {
    /// 已建、进程尚未跑起来。
    Spawned,
    /// 正在干活（收到过 TurnStart）。
    Running,
    /// 在等人（审批 / 输入）。审批门的家（design §6.1）。
    Awaiting,
    /// 空闲 —— 「它说完了」，**不等于**「它做完了」（design §6 硬规则 1）。
    Idle,
    /// 成员自己的任务被显式声明为 done。
    Done,
    /// 本回合失败。
    Failed,
    /// 进程不在（从未起过 / 已退出 / 重启后归位）。**可恢复**，除非 `sealed_at` 有值。
    Offline,
    /// 静默超阈值 / 租约到期（L3）。
    Stalled,
}

/// 怎么给成员**发**消息（能力声明，红线 14：声明即实现）。
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum WorkerChannel {
    /// MCP 工具调用。**只有真能在对方那边落地时才能声明** —— 见 [`Self::CLI_MEMBER`]。
    Mcp,
    /// 写 PTY stdin，best effort（写入协议见 research/04：两次写 + ~150ms）。
    Pty,
    /// 只能一次性派活。
    None,
}

impl WorkerChannel {
    /// CLI 成员的唯一通道：**`Pty`**。
    ///
    /// # 为什么不是 `Mcp`（哪怕它能用 MCP 工具）
    ///
    /// 「有 MCP 面」与「能往它嘴里推消息」是**两件事**。MCP over HTTP 是客户端发起的：
    /// 成员调我们，我们**没有**反向推送通道，工具面里也没有收件箱。
    ///
    /// 所以按「有 MCP 面 ⇒ channel = Mcp」推导，会得到一条**不存在的通道**（红线 14）——
    /// 症状是 `team_send` 永远失败，队长以为派了活而成员从未收到。
    ///
    /// CLI 成员的进程本身就在 PTY 里，唯一能把字送进它回合的是 stdin。`Mcp` 因此留给
    /// 将来的 Chat 成员（`SessionRequest` 是真正的结构化下行通道），不是「有工具」的同义词。
    pub const CLI_MEMBER: Self = Self::Pty;
}

/// 成员怎么**报**结果。与 [`WorkerChannel`] 分开，因为二者可以不同。
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ResultChannel {
    /// MCP 工具调用（`task_update`）。
    Mcp,
    /// 打印 sentinel 行到 stdout（design §5.7）。
    Sentinel,
    /// 报不上来。
    None,
}

/// 准入档位 —— 由三项实测条件组合推出，**不允许调用方自行声明**（design §4.4）。
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AdmissionTier {
    /// hook + MCP：完成 / 结果 / 卡住 全可见。
    A,
    /// hook only：结果靠 sentinel 补，卡住仍可见。
    B,
    /// sentinel only：结果可用，**卡住永远不可知** ⇒ UI 必须写「可能等待输入」。
    C,
}

/// 审批策略。
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ApprovalPolicy {
    /// 逐个交互式批准。
    Interactive,
    /// 进待批队列，由人攒着处理（design §6.1：不冒泡进队长对话）。
    Queue,
    /// 旁路（开关写法落插件数据，红线 15）。
    Bypass,
}

/// 缺省 = 进待批队列（R0b.3：审批不冒泡进队长对话）。
///
/// `Interactive` 会把审批提示写进成员自己的 PTY（队长看不见），`Bypass` 是显式放弃
/// 审批 —— 两者都不该是「没给」的落点。
impl Default for ApprovalPolicy {
    fn default() -> Self {
        Self::Queue
    }
}

/// MCP 配置怎么塞给这个 CLI —— P0 实测得出，属插件数据（红线 15）。
///
/// # 四档的区别是**什么时候 / 往哪写**，不是“哪种更方便”
///
/// | 档 | 生效时机与写入位置 | 典型 CLI |
/// | --- | --- | --- |
/// | [`McpInjection::Argv`] | **本次启动**（`--mcp-config <json>` / `-c key=value`），不写任何文件 | claude-code / codebuddy / qoder / codex |
/// | [`McpInjection::ConfigDir`] | **重定向该 CLI 的配置目录**，再由它自己的 `mcp add` 写**隔离目录** | pi |
/// | [`McpInjection::Subcommand`] | 一次性的 `mcp add` 子命令，写进**用户的全局配置** | grok / opencode |
/// | [`McpInjection::ConfigFile`] | 直接改它的配置文件（`DeploySpec.mcp_config`） | gemini / reasonix |
///
/// 把「子命令写配置」归到 `Argv` 会让执行层给 CLI 传一个它不认的启动参数：**成员起得来，
/// MCP 面却静默不可见**（那就是本轮复审从 `research/admission-matrix.md` 里纠出来的错）。
///
/// # 为什么 `ConfigDir` 是**不带负载**的变体
///
/// 它需要的四个事实（重定向 env 名、目录内文件名、`mcp add` 命令、要镜像的条目）都是
/// **per-CLI 数据**，只允许挂在该 CLI 自己那一行上（`AgentAdmission::config_dir`，红线 15）。
/// 放进变体负载会有两个真实代价：① 本枚举要持久化（`team_member.mcp_injection` 列），
/// 负载会写进**每一个成员行**，于是同一条事实有了第二份拷贝，CLI 升级后旧行与新表会漂移；
/// ② 它会强制 owned 类型（`String` / `Vec`），而 `ADMISSIONS` 是 `static` 数据表 ——
/// 静态表里只能放 `&'static str`，那又过不了 `Deserialize`。所以：**档位是标签，事实在表里**。
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum McpInjection {
    /// 启动参数注入（含 MCP 配置的 JSON / 覆盖项，**本次启动**生效，不写文件）。
    Argv,
    /// 重定向该 CLI 的配置目录，再由它自己的 `mcp add` 写出 MCP 配置。
    ///
    /// 与 [`McpInjection::Subcommand`] 的唯一差别是**写进哪里**：这里的目录是 Neeko 的
    /// 隔离目录（`~/.neeko/team/<team>/<member>/`），用户自己的配置文件零写入。
    ConfigDir,
    /// 用该 CLI 自己的 `mcp add` 子命令写**用户全局**配置（**下一次启动**生效）。
    Subcommand,
    /// 直接写它的配置文件（`Argv` / `Subcommand` 都不支持时的降级）。
    ConfigFile,
    /// 没有 MCP 表面。
    None,
}

/// 成员信号 —— design §5.6 里**本期唯一为 Chat 预留**的形状。
///
/// CLI 侧由 `HookEvent.event` 映射而来；将来 Chat 侧由 `StreamEvent` 映射而来。
/// 观察点因此不需要重写，只需多一个 mapper。
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MemberSignal {
    /// 一轮结束（hook `turn_completed` / `TurnEnd{Completed}`）—— L1。
    TurnCompleted,
    /// 请求批准（hook `approval_requested` / `RequestApproval`）。
    ApprovalRequested,
    /// 请求输入（hook `input_requested`）。
    InputRequested,
    /// 本回合失败（hook `session_failed` / `TurnEnd{Error}`）。
    Failed,
    /// 进程退出 / `SessionDone`。
    Exited,
}

impl MemberSignal {
    /// 这个信号是不是**活性证据**（成员还在干）—— 决定它续不续租约。
    ///
    /// 前三个都是「它刚刚做了什么」；`Failed` / `Exited` 恰好相反：拿它们续期会让
    /// 「成员已经死了」这件事再拖满一个 `lease_ttl` 才被回收，而 AC3 要的正是反方向
    /// （死了就尽快把任务放回板上）。
    #[must_use]
    pub const fn is_liveness(self) -> bool {
        matches!(
            self,
            Self::TurnCompleted | Self::ApprovalRequested | Self::InputRequested
        )
    }
}
