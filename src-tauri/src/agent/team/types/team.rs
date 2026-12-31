//! 团队实体、建队配置与团队状态。

use serde::{Deserialize, Serialize};
use std::path::PathBuf;

use super::member::ApprovalPolicy;
use super::roles::AgentRoleHint;

/// 一个团队：一名队长 + N 名成员 + 一块共享任务板。
///
/// `project_path` 与 `project_id` 是**两个不同的事实**，不要互相顶替：
///
/// | 字段 | 是什么 |
/// | --- | --- |
/// | `project_path` | 团队根的**工作区根**（可以是工作树，落在项目目录之外）|
/// | `project_id` | 拥有这个团队执行环境的**项目 id**（环境的权威是项目）|
///
/// 为什么两者不能合并见 [`crate::agent::team::execution::environment_source`]：路径前缀反查对
/// Neeko 自己的工作树（`~/.neeko/worktrees/<name>`）永远匹配不上。
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Team {
    /// 团队 id，形如 `tm_{nanos_hex}`。
    pub id: String,
    /// 用户可读名字；缺省时由调用方派生（本层不派生）。
    pub name: String,
    /// 用户封存时刻（epoch 毫秒）；`None` = 未封存（团队可恢复）。
    ///
    /// 与 [`TeamState::Sealed`] 是同一件事的两个面：`state` 是机器判据（能不能写），
    /// 这里是可展示的时刻。**不存队长的 PTY 句柄** —— 它是进程期资源，团队行跨重启。
    pub sealed_at: Option<i64>,
    /// 队长的 agent id（`AgentConfig.id`）。
    pub lead_agent_id: String,
    /// 团队根工作区（归一化后的绝对路径）。
    pub project_path: PathBuf,
    /// 拥有这个团队**执行环境**的项目 id。
    ///
    /// 与 `project_path` 不是同一件事：路径是工作区根（可以是工作树，按设计落在项目
    /// 目录之外），id 是环境归属。执行层按 id 精确查表，不再拿路径去反查项目。
    ///
    /// **空串 = v16 之前建的行**（那时环境只能靠路径前缀猜），**不是**「没有项目」：
    /// 写入路径（`bootstrap::plan_team`）对空 id 直接拒绝，所以空只可能来自旧库。
    #[serde(default)]
    pub project_id: String,
    /// 团队所在的**工作树维度**（`project_path` 的地址分量）；`None` = 主 checkout。
    ///
    /// 与 `project_id` 合起来是工作区身份 `(project_id, worktree_path)` —— 同一个项目可以在
    /// 主仓与多个工作树上各有一个团队，而它们分属不同的 Workspace 单元。
    ///
    /// **不是**从路径推导出来的（红线 12）：建队时由调用方给出（前端 `activeWorkspace`），
    /// 后端用 `resolve_workspace` 校验后才落库。`project_path` 则是规范化后的团队根（信任根），
    /// 两者必须指向同一个工作区（`start_team_session` 断言这一点）。
    ///
    /// **`None` 的两种含义**：主 checkout，或 v23 之前建的行（那时没记过这一维）。
    /// 后者只能退回 `project_path` 当工作区根。
    #[serde(default)]
    pub workspace_worktree: Option<PathBuf>,
    /// 建队时间（epoch 毫秒）。
    pub created_at: i64,
    /// 团队状态。
    pub state: TeamState,
    /// 允许被 `team_spawn` 选中的 CLI（`agent_id`）。**空 = 不限制**。
    ///
    /// 空池的语义刻意是「不限制」而不是「一个都不许」：建队是一次性入场动作，
    /// 不该强迫用户在开第一个会话之前先勾选成员；而**限制**是显式动作。
    /// 读那一侧必须把空池**解析**成「当前全部可启动 CLI」再展示
    /// （[`crate::agent::team::options::options_for`]），否则队长会看到空池并以为不能 spawn。
    #[serde(default)]
    pub allowed_agent_ids: Vec<String>,
    /// 成员 `team_spawn` 未传 `model` 时的缺省；`None` = 让该 CLI 用自己配置里的默认。
    #[serde(default)]
    pub default_model: Option<String>,
    /// 成员未传 `workspace` 时的缺省（缺省 = 团队根共享）。
    #[serde(default)]
    pub default_workspace: Workspace,
    /// 成员未传 `approval_policy` 时的缺省（缺省 = 进待批队列，R0b.3）。
    #[serde(default)]
    pub default_approval_policy: ApprovalPolicy,
    /// 成员 `team_spawn` 未传 `persona` 时的缺省角色名；`None` = 无人设。
    ///
    /// 存**名字**而不是快照：角色库是可编辑的，spawn 那一刻才把名字解析成
    /// `Persona` 快照落到成员行上（「成员行携带执行所需的一切」，
    /// `team-domain.md` §2.2）。这里只表达团队的**意图**。
    #[serde(default)]
    pub default_persona: Option<String>,
    /// 成员位的角色预设（面板池位下拉；agent_id → persona 名）。
    ///
    /// 解析链（`mcp::dispatch::spawn`）：显式参数 > **role_hint** > `default_persona` >
    /// 无人设。面板给每个池位挑好角色，队长 spawn 时即使一字不提，后端也按预设
    /// 注入人设 —— 「预设」由用户决定，不由模型自觉。
    #[serde(default)]
    pub role_hints: Vec<AgentRoleHint>,
    /// 成员上限（**不含队长**）。缺省 [`DEFAULT_MAX_MEMBERS`]，合法区间 [`1`, [`MAX_MEMBERS_LIMIT`]]。
    #[serde(default = "default_max_members")]
    pub max_members: u32,
}

/// 成员的缺省上限（不含队长）。
///
/// 取 4 而不是「越大越好」：一个队长同时协调的可观测上限很低（`team_status` 的每行、
/// 每次 `team_wait` 的目标集都要人读），而它同时也是并发 PTY 的数量。
/// 真要走更大的队，用户显式改这一列。
pub const DEFAULT_MAX_MEMBERS: u32 = 4;

/// 成员上限的**硬上界**（`max_members` 的合法区间是 `1..=MAX_MEMBERS_LIMIT`）。
///
/// 上界存在的理由与 [`DEFAULT_MAX_MEMBERS`] 同源：每个成员是一个真进程 + 一份隔离配置
/// 目录 + 一条 PTY 缓冲。给一个「想要 200 个成员」的输入一个安静的截断，比拒绝更糟 ——
/// 用户以为配上了。
pub const MAX_MEMBERS_LIMIT: u32 = 8;

/// serde 缺省：`max_members` 缺失时取 [`DEFAULT_MAX_MEMBERS`]。
///
/// 单独成函数是因为 `#[serde(default)]` 对 `u32` 会给出 `0` —— 而 `0` 是一个被
/// [`MAX_MEMBERS_LIMIT`] 区间**拒绝**的值。用默认值表达「没给」，用区间表达「给错了」。
const fn default_max_members() -> u32 {
    DEFAULT_MAX_MEMBERS
}

/// 建队时的团队配置入参（`start_team_session` 的 `config`，也用于 `team_options` 的解析）。
///
/// 与 [`Team`] 的五个配置列**同名同义**：一份数据，两个用途（写入口 / 读出来的解析）。
/// 分成两个类型而不是复用 `Team`，是因为建队时其余字段（id / 会话 / 路径 / 状态）由
/// 后端决定，调用方不该有机会传它们。
///
/// 每个字段都带 serde 缺省，所以面板可以只传它真的改过的那几项（`None` 整个不传 = 全默认）。
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TeamConfig {
    /// 允许被 `team_spawn` 选中的 CLI（空 = 不限制）。
    #[serde(default)]
    pub allowed_agent_ids: Vec<String>,
    /// 成员未传 `model` 时的缺省。
    #[serde(default)]
    pub default_model: Option<String>,
    /// 成员未传 `workspace` 时的缺省。
    #[serde(default)]
    pub default_workspace: Workspace,
    /// 成员未传 `approval_policy` 时的缺省。
    #[serde(default)]
    pub default_approval_policy: ApprovalPolicy,
    /// 成员未传 `persona` 时的缺省角色名（必须在角色库里；`None` = 无人设）。
    #[serde(default)]
    pub default_persona: Option<String>,
    /// 成员位的角色预设（池位下拉；与 `Team::role_hints` 同名同义）。
    #[serde(default)]
    pub role_hints: Vec<AgentRoleHint>,
    /// 成员上限（不含队长）。
    #[serde(default = "default_max_members")]
    pub max_members: u32,
}

impl Default for TeamConfig {
    fn default() -> Self {
        Self {
            allowed_agent_ids: Vec::new(),
            default_model: None,
            default_workspace: Workspace::default(),
            default_approval_policy: ApprovalPolicy::default(),
            default_persona: None,
            role_hints: Vec::new(),
            max_members: DEFAULT_MAX_MEMBERS,
        }
    }
}

/// 团队状态 —— **意图**，不是运行态。
///
/// `Open → Closing → Sealed` 单向；唯一的反向边是「关闭被重启打断」：`boot::reconcile`
/// 把 `Closing` 归位回 `Open`（让用户重试），因为那次关闭的进程全部已随重启消失。
///
/// # 为什么 `Active` 改叫 `Open`、`Closed` 改叫 `Sealed`
///
/// 旧的 `Active` 同时表达了「进程在跑」与「团队可以用」，于是 app 重启后它必然说谎
/// （进程没了，状态还是 active）。运行态一律由现实推导（成员 `offline`），团队状态只回答
/// **用户意图**：这个团队还能不能派活 / 能不能恢复；`Sealed` = 用户封存了它，不可恢复、可删除。
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TeamState {
    /// 打开：可派活、可恢复（与「此刻有没有进程」无关）。
    Open,
    /// 正在协商关闭（成员被要求收尾，进程尚未全退）。可重试。
    Closing,
    /// 已封存：只读、可删除、**不可恢复**（用户显式动作才能到这里）。
    Sealed,
}

/// 工作区。任务与成员共用同一套语义。
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Workspace {
    /// 团队根工作区（多成员共享 ⇒ 同 cwd，归因只能靠 env，见 design §5.4）。
    Shared,
    /// 独立 worktree + 分支（P4 隔离）。
    Worktree {
        /// worktree 路径。
        path: PathBuf,
    },
    /// 只读（成员不得写盘）。
    ReadOnly,
}

/// 缺省 = 团队根共享。
///
/// 它是**配置列**（`Team.default_workspace`）的缺省，也是 `Workspace` 作为数据在
/// 序列化缺省时的取值：隔离（`Worktree`）是显式动作，因为它的路径必须落在团队根内
/// 且由调用方给出。
impl Default for Workspace {
    fn default() -> Self {
        Self::Shared
    }
}
