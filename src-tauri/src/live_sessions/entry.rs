//! Live session 的运行时词表与条目形状（无 IO，可直测）。
//!
//! 词表**刻意不复用** `agent::chat::session_store::SessionStatus`：那是持久化词表
//! （只有 `Closed`，没有被 `Failed` / `Stopped` 区分的必要），且被 `agent_sessions.db`
//! 的 `status` 列语义绑住。运行时词表与持久化词表之间只有一条单向投影
//! （`cursor::from_entry`）—— 否则「加一个 UI 状态」就要改数据库语义。

use chrono::{DateTime, Utc};

use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

// 词表本体在 `common::agent::title`（conversation 也要用同一份判据）；
// 这里 `pub use` 保持 `entry::TitleSource` 的既有路径可用。
pub use crate::common::agent::title::TitleSource;
use crate::common::git::WorkspaceSession;

/// 会话种类。
///
/// 新增种类 = 加一个 variant + 一个 wiring 生产者（`wiring/{chat,pty}.rs`）；
/// 证据仲裁（`evidence::arbitrate`）与快照接口不变。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum SessionKind {
    /// Agent Chat 会话（长驻 agent 进程 + 事件流）。
    Chat,
    /// 终端会话（本地 PTY / WSL / SSH）。
    Terminal,
}

/// 运行时状态（视图**只渲染**它，不得推断）。
///
/// **不派生 `Ord`**：状态之间没有全序大小关系 —— tab 聚合优先级见
/// `evidence::aggregate_states`（`awaitingApproval > running > failed > ready > unverified > stopped`），
/// 侧栏排序的「是否正在干活」见 [`SessionState::is_busy`]，快照再按 `updated_at` 排。
/// 给枚举加一个隐式声明序会让 `sort_by_key(|s| s.state)` 静默排出另一套语义。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum SessionState {
    /// 就绪 / 空闲 —— **由来源宣告**（hook 的 `turn_completed` / CLI 的 `idle`）。
    ///
    /// 它不能由"安静了"产生。安静只能说明"我们没有证据"，那是 [`Self::Unverified`]。
    Ready,
    /// 正在处理一轮 —— **由证据产生**（本轮有输出 / CLI 自报 working / 用户刚提交）。
    ///
    /// 旧文档说"进程活着即为该态，不做静默推断"，而代码在做静默推断。现在两边一致：
    /// 没有正向证据就不是这个态。
    Running,
    /// **我们不知道**：本轮没有（或已没有）新鲜证据。
    ///
    /// 这不是错误态，是诚实态。它出现的两种情形：
    ///
    /// 1. 会话刚建立 / 用户刚提交，还没有任何来源说过话；
    /// 2. 纯 PTY 的输出停了超过 `wiring::pty::RUNNING_WINDOW` —— 输出推断只敢说
    ///    "刚刚有东西在动"，不敢说"这一轮结束了"，所以它到期就撤诉。
    ///
    /// 有 hook 的会话几乎见不到它：hook 会明确宣告 `running` / `ready`。
    Unverified,
    /// 等待用户审批 / 澄清。
    AwaitingApproval,
    /// 失败终止。
    Failed,
    /// 正常终止（进程退出 / 会话关闭）。
    Stopped,
}

impl SessionState {
    /// 是否已终止。终止态**吸收一切迟到信号**（见 `registry::apply_transition` 的短路）。
    #[must_use]
    pub const fn is_terminal(self) -> bool {
        matches!(self, Self::Failed | Self::Stopped)
    }

    /// 是否正在干活（`Running` 或 `AwaitingApproval`）：侧栏优先展示组，与前端 `isBusySession` 同判据。
    #[must_use]
    pub const fn is_busy(self) -> bool {
        matches!(self, Self::Running | Self::AwaitingApproval)
    }
}

/// 会话归属：这条会话是**谁开的**。
///
/// # 为什么它必须是持久在条目上的一列，而不是从别处推导
///
/// 「哪条 PTY 属于哪个团队成员」只在**起进程的那一刻** 100% 已知：hook 可能没装 / 被用户关掉 /
/// 进程在发任何事件前就退出；而路径与标题都不是身份（红线 12）。所以归属由起进程的一方
/// 在 [`crate::live_sessions::wiring::pty::TerminalRegistration`] 里写入。
///
/// 生命周期与条目完全一致（自然退出删行、显式关闭 → `Stopped`），**不需要第二套清理逻辑**。
/// 名字避开 `SessionOwner`：那个名字在 `terminal::router` 里已表示「哪个后端持有会话」。
///
/// # 它进 wire，但只回答「这条会话属于谁」
///
/// 序列化形态是判别联合（`{"kind":"user"}` / `{"kind":"teamMember",teamId,memberId}`），
/// 前端**只**用它把成员会话从侧栏会话列表里摘出去、并给团队行标「当前」。
/// 成员的**状态 / 租约 / 队长身份**一概不在这里 —— 那些是花名册的事实（红线 17）。
/// 尤其**不**加 `role`：那会让 `live_sessions` 反向依赖 `agent::team`（本模块今天零依赖它，
/// 而它刻意只经 `view::MemberSessionLookup` 端口问会话域），并给「谁是队长」造一份会陈旧的副本。
///
/// 注意 `rename_all` 只改**variant 名**，struct variant 的**字段名**要另用
/// `rename_all_fields` —— 少了它 wire 上是 `team_id` / `member_id` 而 TS 声明 `teamId`
/// （前端读 `undefined`，静默不报错）：判据 `view_serializes_attribution`。
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum SessionAttribution {
    /// 用户自己开的终端 / 会话。
    #[default]
    User,
    /// 团队成员：起进程时由团队执行层写入。
    TeamMember {
        /// 所属团队。
        team_id: String,
        /// 成员 id。
        member_id: String,
    },
}

impl SessionAttribution {
    /// 这条会话是不是**这个成员**的。
    #[must_use]
    pub fn is_member_of(&self, team_id: &str, member_id: &str) -> bool {
        matches!(
            self,
            Self::TeamMember {
                team_id: t,
                member_id: m,
            } if t == team_id && m == member_id
        )
    }
}

/// 一个 tab 的运行时状态（多 tab 聚合的最小单元）。
///
/// 身份是 `native_session_id`（= hook 事件的 `agent_session_id`）。tab 的状态仍由
/// `evidence::arbitrate` 判定；行级 `state` 是这些 tab 的聚合投影（见
/// [`crate::live_sessions::evidence::aggregate_states`]），且只能由注册表的
/// `refresh_line_projection` 写入 —— 禁止在别处直接改行级字段。
#[derive(Debug, Clone)]
pub struct TabState {
    /// 该 tab 的原生会话 id（opencode session id；hook 事件携带、trim 后非空）。
    pub native_session_id: String,
    /// tab 内唯一判定：`arbitrate(&observations, turn).unwrap_or(Unverified)`。
    pub state: SessionState,
    /// 该 tab 的真标题（空串 = `Placeholder`，沿用行级不变量）。
    pub title: String,
    /// 标题来源（质量顺序见 [`TitleSource`]）。
    pub title_source: TitleSource,
    /// 当前轮次（仲裁坐标；只有强来源 `TurnStarted` 会翻轮）。
    pub turn: u32,
    /// 当前轮次里的全部观察（每条来源至多一条）。
    pub observations: Vec<crate::live_sessions::evidence::Observation>,
    /// 最近一次活动时刻：active tab 被删除后挑选「最近活动」继任者的依据（tab 内部时钟，
    /// 与行级 `updated_at` 无关）。更新点：权力事件（含 Viewed/Renamed）与 tab 状态变化。
    pub last_activity_at: DateTime<Utc>,
}

impl TabState {
    /// 该 tab 是否有可展示的真标题（与行级 `has_real_title` 同一判据）。
    #[must_use]
    pub const fn has_real_title(&self) -> bool {
        !self.title.is_empty()
    }
}

/// 一条 live session 条目（注册表的 value）。
#[derive(Debug, Clone)]
pub struct SessionEntry {
    /// 后端铸造的会话 id（chat：`agent_stream` 返回的 id；terminal：PTY 会话 id）。
    pub session_id: String,
    /// 会话种类。
    pub kind: SessionKind,
    /// 这条会话是谁开的（见 [`SessionAttribution`]）。
    pub attribution: SessionAttribution,
    /// 该会话使用的 agent（纯 shell terminal 为 `None`）。
    pub agent_id: Option<String>,
    /// **执行地址**（红线 12：地址是身份，不是字符串前缀）。
    pub workspace: WorkspaceSession,
    /// 已解析的执行根。既是 `ResumeCursor.cwd` 的投影来源，也是
    /// 「这个会话属于哪个单元」的判据（`UnitScope::owns`）——
    /// 地址本身没有路径分量，无法直接参与路径归属判定。
    pub cwd: String,
    /// 当前状态（只能经 `Registry::apply(signal)` 改变）。
    pub state: SessionState,
    /// 当前标题（由 `title::admit` + `title::should_upgrade` 裁决，只在
    /// `upgrade_title` 一处写入）。
    pub title: String,
    /// 标题来源（质量顺序见 [`TitleSource`]）。
    pub title_source: TitleSource,
    /// agent 侧的**原生**会话 id（CLI 自己的 session id），用于恢复。
    ///
    /// 来源只有一处：CLI hook 上报的 `HookEvent.agent_session_id`。它是
    /// `conversation::adapter::resume_command` 唯一的入参 —— neeko 自己的 `session_id`
    /// 对 CLI 毫无意义，拿它拼不出 `--resume`。
    ///
    /// **进 wire 契约，但只有一个方向**：视图不显示它，前端只用它铸 conversation
    /// 定位键（`conversationIdOf`，任务面板用）；后端 `live_session_resume_command` 也读它。
    ///
    /// **可改绑**：CLI 在同一 PTY 里 `new` / `/new` 之后就换成了另一条会话，具体转移与
    /// 「只认权威事件」的门槛见 [`Registry::record_native_session_id`]。
    pub native_session_id: Option<String>,
    /// 会话开始时刻。
    pub started_at: DateTime<Utc>,
    /// 最近一次**行级运行状态变化**的时刻（UI 的相对时间与快照同组排序键用它）。
    ///
    /// 只在 `state` 经执行信号真实迁移时刷新（含 tabs 模式的行聚合 `state` 迁移与 PTY 终态）；
    /// 查看（`Viewed` / 切 active tab）、改名、标题升级、native id 改绑、`has_user_input`
    /// 置位、安静撤诉都**不**刷新它 —— 点击查看看似“活动”却不能冒充运行。
    /// 唯一例外是 `adopt` 继承源行的 `updated_at`（同一会话的延续，不取新进程出生时间）。
    pub updated_at: DateTime<Utc>,
    /// 已完成的回合数。
    pub turn_count: u32,
    /// **当前轮次**（`0` = 会话刚注册，还没有任何一轮开始）。
    ///
    /// 观察（`evidence::Observation`）带这个坐标，仲裁据此判断"哪条事实还作数"。
    /// 只有 rank ≥ [`evidence::Source::Screen`] 的来源能推进它（见 `evidence::turn_after`）——
    /// 输出活动不能翻轮，否则持续输出的纯 PTY 会把 hook / OSC 的真事实一直冲掉。
    ///
    /// 它与 `turn_count` 是两件事：`turn_count` 是**已完成**的回合数（持久化用），
    /// 本字段是**当前**轮次（仲裁用）。两者在同一次 `TurnFinished` 上分别 +1 与不变。
    pub turn: u32,
    /// 用户是否已经在这个会话里**发出过输入**（= 侧栏该把它列出来的时刻）。
    ///
    /// 一旦置位就不再回落：发送那一刻标题已经拿到，用户就该在侧栏看到这条会话 ——
    /// 不必等 agent 跑完。置位点：终端的用户提交、chat 的 `agent_stream`（真回合）、
    /// CLI 的 hook 上报。**打开 tab 不置位**（PTY / 静默会话的创建不算用户在用它）。
    pub has_user_input: bool,
    /// 最近一次终端用户提交的单调序号（仅内存；歧义消歧的输入时间序，不落盘）。
    pub(crate) last_input_seq: u64,
    /// 这条会话此刻**只由右侧 dock 承载**（= 左侧项目会话列表不该列出它）。
    ///
    /// 这是**前端写回的事实**，不是本域推导出来的：只有知道 tab 归属的一侧
    /// （`editorTabSelectors.selectSessionSurfaceEntries`）100% 知道某个会话被中心工作区
    /// 承载还是被 dock 承载 —— 与 [`SessionAttribution`] 同一类决定（归属同样只有起进程的
    /// 一侧知道）。本域只存不猜、不做归因。
    ///
    /// 写回规则只有一条：**只写「当前被某个 tab 承载」的会话**，没有 tab 的会话保持上次的
    /// 值。于是「关闭中心 tab」仍留下可点回的恢复行，而「关闭 dock tab」保持隐藏。
    /// 它必须持久化：布局是纯内存的，重启后没有任何输入能重现这条事实。
    ///
    /// 它**不参与状态机转移**（不是 `Signal`），也不是 UI 视觉状态。
    pub docked_only: bool,
    /// 当前轮次里的**全部观察**（每条来源至多一条）。
    ///
    /// `state` 由它经 `evidence::arbitrate` 得出 —— 这是"谁说得对"的唯一判定点。
    /// 旧轮次在翻轮时立即作废（`evidence::record`），所以列表有界（≤ `Source` 变体数）。
    ///
    /// 它替代了 `awaiting_user_activity` 那个单向布尔：门需要的"上一条真事实还作数吗"
    /// 这个问题，由轮次坐标本身回答。
    pub observations: Vec<crate::live_sessions::evidence::Observation>,
    /// 多 tab 集合；空 = 未进入 tab 模式（既有单会话路径）。
    pub tabs: BTreeMap<String, TabState>,
    /// 当前查看的 tab（必须是 `tabs` 的 key）；`tabs` 为空时恒 `None`。
    pub active_tab: Option<String>,
    /// 这一行的 PTY 是否已经结束（进程退出 / 会话关闭的终态信号已到达）。
    ///
    /// 与 `state.is_terminal()` 不同：tab 聚合可能因为单个 tab `Failed` 而呈现终态，
    /// 但那不是「这一行结束」—— 后续 tab 事件仍可路由并把聚合改回非终态。
    /// tab 路由入口与用户输入守卫用本字段（或单会话行的终态）判断行是否已经结束。
    pub(crate) line_ended: bool,
}

impl SessionEntry {
    /// 新建条目：状态从 [`SessionState::Unverified`] 开始，时间戳取当前时刻。
    ///
    /// 标题恒为**空串的 `Placeholder`** —— 标题只能经注册表的 `upgrade_title` 写入。
    /// 留一个 title 参数就等于开一条绕过准入判据（`title::admit`）的旁路：登记路径
    /// 会拿到未经准入的成品，而单调升级会让它粘住（弱级永不覆盖强级）。
    /// 调用方要命名，就在登记后依次上报候选（见 `wiring::chat`）。
    #[must_use]
    pub fn new(
        session_id: impl Into<String>,
        kind: SessionKind,
        agent_id: Option<String>,
        workspace: WorkspaceSession,
        cwd: impl Into<String>,
    ) -> Self {
        let now = Utc::now();
        Self {
            session_id: session_id.into(),
            kind,
            attribution: SessionAttribution::User,
            agent_id,
            workspace,
            cwd: cwd.into(),
            // 还没有任何来源说过话 —— 这是"不知道"，不是"就绪"（design §3.3）。
            state: SessionState::Unverified,
            title: String::new(),
            title_source: TitleSource::Placeholder,
            native_session_id: None,
            started_at: now,
            updated_at: now,
            turn_count: 0,
            turn: 0,
            has_user_input: false,
            last_input_seq: 0,
            // 前台没有任何 tab ⇒ 谈不上「只由 dock 承载」，默认不属于 dock。
            docked_only: false,
            observations: Vec::new(),
            tabs: BTreeMap::new(),
            active_tab: None,
            line_ended: false,
        }
    }

    /// 覆盖初始状态（只改 `state` 字段、不附带证据观察；供显式已知初态的场景使用）。
    /// 生产终端登记**不**预设状态（`wiring::pty::register_terminal` 保留 `Unverified`）。
    #[must_use]
    pub const fn with_state(mut self, state: SessionState) -> Self {
        self.state = state;
        self
    }

    /// 登记时带上 agent 原生会话 id（chat：adapter 握手/创建即已知，见
    /// `wiring::chat::ChatRegistration::native_session_id`）。
    #[must_use]
    pub fn with_native_session_id(mut self, native_session_id: Option<String>) -> Self {
        self.native_session_id = native_session_id;
        self
    }

    /// 登记时的初始可见性（chat 的三种启动形态各不相同，见
    /// `wiring::chat::ChatRegistrationKind`）。
    #[must_use]
    pub const fn with_user_input(mut self, has_user_input: bool) -> Self {
        self.has_user_input = has_user_input;
        self
    }

    /// 登记归属。终端与 chat 默认都是 [`SessionAttribution::User`]；
    /// 团队执行层是**唯一**写入 `TeamMember` 的地方。
    #[must_use]
    pub fn with_attribution(mut self, attribution: SessionAttribution) -> Self {
        self.attribution = attribution;
        self
    }

    /// 是否有可展示的真标题 —— **唯一判据**（注册表内部与 hook 投影共用）。
    ///
    /// 退化为「非空」是因为 [`title::admit`](crate::live_sessions::title::admit) 对
    /// `Placeholder` 恒返回 `None`：于是 `title_source == Placeholder ⟺ title.is_empty()`
    /// 恒成立（持久化不变量）。
    ///
    /// **只适用于 `SessionEntry`**：wire 上的 `SessionView.title` 永远非空（视图层用
    /// [`SessionView::placeholder_label`] 补齐），所以前端 `isNamedSession` 看的是
    /// `titleSource`，不是空串 —— 两处判据不同，别互相"化简"。
    #[must_use]
    pub const fn has_real_title(&self) -> bool {
        !self.title.is_empty()
    }

    /// 是否已进入多 tab 模式（`tabs` 非空）。
    ///
    /// 不变量：`has_tabs() ⟺ active_tab.is_some()`；`tabs` 为空时走既有单会话路径，
    /// 行为逐字不变。
    #[must_use]
    pub fn has_tabs(&self) -> bool {
        !self.tabs.is_empty()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ws(project_id: &str, worktree: Option<&str>) -> WorkspaceSession {
        WorkspaceSession::of(project_id, worktree.map(str::to_string))
    }

    /// 标题来源的 `Ord` **就是**质量顺序 —— `should_upgrade` 依赖它，
    /// 顺序错了会让 Placeholder 覆盖 Native（且没有任何编译错误）。
    #[test]
    fn title_source_order_encodes_quality() {
        let order = [
            TitleSource::Placeholder,
            TitleSource::Prompt,
            TitleSource::Native,
            TitleSource::User,
        ];
        for pair in order.windows(2) {
            assert!(pair[0] < pair[1], "{:?} 必须弱于 {:?}", pair[0], pair[1]);
        }
    }

    #[test]
    fn terminal_state_helpers() {
        assert!(!SessionState::Ready.is_terminal());
        assert!(!SessionState::Running.is_terminal());
        assert!(!SessionState::AwaitingApproval.is_terminal());
        assert!(SessionState::Failed.is_terminal());
        assert!(SessionState::Stopped.is_terminal());
    }

    #[test]
    fn busy_state_matches_running_and_awaiting_approval_only() {
        assert!(SessionState::Running.is_busy());
        assert!(SessionState::AwaitingApproval.is_busy());
        for state in [
            SessionState::Ready,
            SessionState::Unverified,
            SessionState::Failed,
            SessionState::Stopped,
        ] {
            assert!(!state.is_busy(), "{state:?} 不在侧栏运行优先组");
        }
    }

    /// 新条目**没有标题**：标题只能经注册表的 `upgrade_title` 写入。
    ///
    /// 留一个 title 参数就等于开一条绕过准入判据（`title::admit`）的旁路 ——
    /// 而单调升级会让绕过判据的噪声粘住。
    #[test]
    fn new_entry_starts_unverified_with_zero_turns_and_no_title() {
        let entry = SessionEntry::new(
            "s1",
            SessionKind::Chat,
            Some("pi".into()),
            ws("p1", None),
            "/proj",
        );
        assert_eq!(
            entry.state,
            SessionState::Unverified,
            "还没有任何来源说过话 —— 不知道，不是就绪"
        );
        assert_eq!(entry.turn_count, 0);
        assert_eq!(entry.title, "");
        assert_eq!(entry.title_source, TitleSource::Placeholder);
        assert_eq!(entry.started_at, entry.updated_at);
    }

    #[test]
    fn with_state_overrides_the_initial_state() {
        let entry = SessionEntry::new(
            "s1",
            SessionKind::Terminal,
            None,
            ws("p1", Some("/proj-wt")),
            "/proj-wt",
        )
        .with_state(SessionState::Running);
        assert_eq!(entry.state, SessionState::Running);
        assert_eq!(entry.kind, SessionKind::Terminal);
        assert_eq!(entry.agent_id, None);
    }

    /// 新条目未进入多 tab 模式：`tabs` 为空、`active_tab` 为 `None`、`has_tabs()` 为 false。
    #[test]
    fn new_entry_starts_without_tabs() {
        let entry = SessionEntry::new(
            "s1",
            SessionKind::Terminal,
            Some("opencode".into()),
            ws("p1", None),
            "/proj",
        );
        assert!(entry.tabs.is_empty());
        assert!(entry.active_tab.is_none());
        assert!(!entry.has_tabs());
    }
}
