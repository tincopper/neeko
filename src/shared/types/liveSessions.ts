/**
 * live-sessions 注册表快照的前端镜像（与 Rust `live_sessions::view` 逐字对应）。
 *
 * **这是视图层唯一的状态 / 标题来源**：tab 标题、侧栏单元角标、侧栏会话子列表都是
 * 同一份快照的纯投影 —— 视图不持有状态副本、不推断状态、不写标题。
 *
 * 字段形状由 Rust 侧的 `view_serializes_with_camel_case_fields_and_enum_values`
 * 用例钉住（camelCase 键 + 枚举小驼峰值）。
 */

/** 会话种类（Rust `SessionKind`）。 */
export type SessionKind = 'chat' | 'terminal';

/**
 * 会话归属（Rust `SessionAttribution`，`#[serde(tag = "kind")]`）。
 *
 * 两半都是**起进程时写入的事实**（`with_attribution`），没有变更路径 —— 所以它不是
 * “团队此刻有几个成员”这类会变的状态，只有“这条 PTY 是谁开的”。
 */
export type SessionAttribution =
  | { kind: 'user' }
  | { kind: 'teamMember'; teamId: string; memberId: string };

/**
 * 运行时状态（Rust `SessionState`）。视图**只渲染**它，不得推断。
 *
 * 注意它**不是**持久化词表 `SessionStatus`：后者只有 `Closed`，没有被 Failed / Stopped
 * 区分的必要（见 design §6「不复用 SessionStatus」）。
 */
export type SessionState =
  | 'ready'
  | 'running'
  | 'awaitingApproval'
  | 'failed'
  | 'stopped'
  /** **我们不知道** —— 这一轮没有（或已没有）新鲜证据。
   *
   * 它不是错误态，是诚实态：没装 hook 的会话在安静之后就该显示它，而不是猜「就绪」。
   * 后端把它落库时投影成 `running`（保守方向），所以它不跨重启存活。 */
  | 'unverified';

/**
 * 标题来源（Rust `TitleSource`），质量顺序 `placeholder < prompt < native < user`。
 *
 * 两层用途：后端决定「谁能覆盖谁」；前端 `isNamedSession` 用它回答「有没有真标题」
 * （`≠ placeholder`）。**不要**改成判 `title` 是否非空 —— wire 上的 `title` 永远非空
 * （无真标题时是后端合成的身份标签），用非空判会让占位标签冒充真标题。
 */
export type TitleSource = 'placeholder' | 'prompt' | 'native' | 'user';

/** 一条 live session 的前端形态（Rust `SessionView`）。 */
export interface SessionView {
  /** 会话 id：chat 用 `tab.data.sessionId`，terminal 用 `tab.data.ptySessionId`。 */
  sessionId: string;
  kind: SessionKind;
  /**
   * 这条会话属于**谁**（Rust `SessionAttribution`，判别联合）。
   *
   * 用途只有一个：把成员会话从侧栏的“我的会话”里摘出去，并给团队行标“当前”。
   * **不**用于展示成员状态 —— 那是花名册的事（成员六态 / 租约 / 待批队列只在团队面板）。
   * 尤其这里**没有** `role`：谁是队长是 `TeamSummary.leadMemberId` 的事实（红线 17）。
   */
  attribution: SessionAttribution;
  /** 该会话的 agent（纯 shell terminal 为 `null` ⇒ 图标回落 `cli.svg`）。 */
  agentId: string | null;
  /**
   * 执行地址 key（`WorkspaceSession.key()`）—— **后端铸造的唯一 key**。
   *
   * 单元分组只允许用它做相等比较：禁止在 selector 里拼分隔符或比路径前缀（红线 12）。
   */
  workspaceKey: string;
  title: string;
  titleSource: TitleSource;
  state: SessionState;
  /** ISO8601 */
  startedAt: string;
  /**
   * ISO8601 —— 最近一次行级运行状态变化时刻（UI 相对时间与组内排序键）。
   * 只在运行状态迁移时刷新；点击查看、改名、标题变化都不刷新它。
   */
  updatedAt: string;
  turnCount: number;
  /**
   * 用户是否已经在这个会话里**发出过输入**（Rust `SessionEntry::has_user_input`）。
   *
   * 打开 tab 就会创建 PTY / 静默会话，agent CLI 往往还会自己发 OSC 标题 —— 所以
   * 「有标题」不等于「有人在用」。这是侧栏列出的**必要而非充分**条件（见
   * `isListedSession`：还要求已有**真标题**，占位标签不算）。
   */
  hasUserInput: boolean;
  /**
   * 这条会话**当前只由右侧 dock 承载**（因此不进左侧项目会话列表）。
   *
   * **写者**：布局观察者 `sessionSurfaceSync`（唯一知道 tab 归属的一侧）。它把
   * 「有 tab 承载的会话」写回后端，后端只存不猜；没有 tab 的会话保持上次的值 ——
   * 所以「关闭中心 tab 后的恢复入口」照旧列出，「关掉 dock tab」也不会落回左侧。
   * 这条事实**跨重启有效**（`agent_sessions.db` 上的一列）。
   *
   * **读者**：左侧判据 `isDockedOnlySession`（单元子列表 / 计数 / 最近会话 / 父行高亮）。
   * 不要用它做视觉状态（tab 的外观、图标、标题都不看这个字段）。
   */
  dockedOnly: boolean;
  /**
   * CLI 自己的会话 id（`--resume` 与 conversation 域的复合键都用它）。
   *
   * `null` = 这个 CLI 没装 hook / 还没上报 —— 那是「还不知道」，不是「不支持」：
   * 消费侧据此**禁用**入口，不得宣称「这条会话没有 transcript」。
   *
   * 复合键走 `conversationIdOf(agentId, nativeSessionId)`（唯一铸造点），
   * 不要自己拼 `agentId:nativeId`。
   */
  nativeSessionId: string | null;
}

/**
 * 会话的**定位身份**：会话种类 + 后端铸造的 id + 所属单元 key。
 *
 * 只在「需要跨 tab / live 快照求交」的派生层使用；同一条会话的判据仍由
 * `isSameSession` 统一消费，禁止调用侧只比较字段子集。
 */
export type SessionRef = Pick<SessionView, 'workspaceKey' | 'kind' | 'sessionId'>;

/** `list_live_sessions` 回包（Rust `LiveSessionsSnapshot`）。 */
export interface LiveSessionsSnapshot {
  version: number;
  sessions: SessionView[];
}

/** `wait_live_sessions` 回包（Rust `LiveSessionsWait`）。 */
export interface LiveSessionsWait {
  version: number;
  /** `false` = 超时（这段时间没有任何变更），此时 `version === since`。 */
  changed: boolean;
}
