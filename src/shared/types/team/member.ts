/** 成员相关：花名册行（`MemberStatusView`）· 成员详情 · 角色库预设。 */

import type {
  AdmissionTier,
  ApprovalPolicy,
  DoneVerification,
  MemberRole,
  MemberState,
  WorkerChannel,
  Workspace,
} from './enums';
import type { MemberEventView } from './events';
import type { TaskCard } from './task';

/**
 * 一名成员**此刻**的运行态（`view.rs::LiveSession`）。
 *
 * 由后端向 `live_sessions` 注册表查一次得到，**不落库** —— 所以它不可能是「陈旧的句柄」：
 * 没有进程就是 `live: false`，而不是一个点下去会失败的 id。
 */
export interface MemberSessionView {
  /** 此刻真的有进程。 */
  live: boolean;
  /** 活着的 PTY 会话 id（`live === false` 时恒为 `null`）。 */
  terminalId: string | null;
}

/**
 * 花名册一行：**身份 + 状态 + 它能被打开的那个终端** —— 不含任何正文。
 *
 * 五个附加字段回答面板的三件事（`view.rs::MemberStatusView`）：「这是谁」
 * （`agentId` / `tier`）、「它在哪干活」（`workspace`）、「我怎么看它」
 * （`session` / `channel`）、「它还能不能被叫起来」（`sealed`）。缺了 `session`，
 * 成员进程虽然在跑、用户却只能看见队长 —— 那正是「看着一队 agent 干活」的反面。
 */
export interface MemberStatusView {
  memberId: string;
  name: string;
  role: MemberRole;
  state: MemberState;
  /** 取证水位线（见 [`DoneVerification`]）。 */
  verification: DoneVerification;
  /** 在飞任务的租约剩余秒：`null` = 无在飞任务；`0` = 已超时（尚未回收）。 */
  leaseRemainingSecs: number | null;
  /** 它跑的是哪个 CLI（`AgentConfig.id`）—— 花名册上的第一枚 chip。 */
  agentId: string;
  /**
   * 它**此刻**的运行态（活会话 + 会话 id）。**这是「打开成员终端」的唯一凭据。**
   *
   * 与 `sealed` 正交：`session.live` 回答「现在有没有进程」，`sealed` 回答「用户关掉过没有」。
   * 收尾窗口里两者会短暂同时为真（用户点了关闭，进程还没退干净），那不是矛盾。
   *
   * 成员是 Neeko 起的 PTY，会话 id 只在团队域里，前端推不出来（红线 12）。
   * `live === false` 时按钮必须置灰并写出理由，不能点下去再报错。
   */
  session: MemberSessionView;
  /** 用户封存过这个成员（落库的用户意图，跨重启有效）。 */
  sealed: boolean;
  /**
   * 这个成员**还回不回来**：有原生会话 id，且它的 CLI 有原生续接形态。
   *
   * **后端派生的事实**（`view.rs::MemberStatusView::resumable`），不是前端能算出来的：
   * 「哪个 CLI 支持哪种续接语法」住在会话域的适配器表里，前端没有也不该有那张表。
   *
   * 三条容易读错的地方：
   *
   * 1. **它不是 `!live`**。进程活着的时候它照样可能是 `true` —— 两个事实回答两个问题
   *    （「现在能不能接管」vs「进程没了还接不接得回来」）。
   * 2. **它与 `sealed` 正交**。`sealed` 是用户意图（关掉过没有），`resumable` 是能力；
   *    封存的成员照样有原生 id、照样可看历史，但**不许**被恢复（恢复等于撤销用户的决定，
   *    后端也会拒绝）。
   * 3. `true` ⇒ [`MemberStatusView.agentSessionId`] 非空（有 id 才谈得上续接）；反过来不成立：
   *    有 id 但 CLI 没有续接形态（qoder / gemini）是 `false`，那时只能看记录。
   *
   * 判据的**唯一**落点是 `utils/memberTerminal.ts::openTerminalAction` —— 组件不得自己
   * 拿 `resumable && !live` 重算一遍（那会造出第二个判据点）。
   */
  resumable: boolean;
  /** 它在哪个工作区干活（共享团队根 / 独立 worktree / 只读）。 */
  workspace: Workspace;
  /**
   * CLI 的**原生会话 id**（`conversation` 域拼 `agentId:nativeId` 用）。
   *
   * 与 `session.terminalId` 是两件事：后者是**活的 PTY**（进程一没就不是活会话），
   * `agentSessionId` 是磁盘上的**会话记录**（进程没了仍在）—— 「已退出」的成员
   * 因此仍能打开历史 transcript，`team_resume` 也靠它把对话接上。
   *
   * `null` = 这个成员还没上报过任何 hook 事件（它是唯一的登记口）。
   */
  agentSessionId: string | null;
  /**
   * 人设名（spawn 时刻从角色库快照到成员行上的；`null` = 无人设）。
   *
   * 只有名字：正文已经进了那个成员的启动 argv，前端不需要也不该再读它。
   */
  persona: string | null;
  /** 怎么给它发消息（CLI 成员恒为 `pty`）。 */
  channel: WorkerChannel;
  /** 准入档位（`c` 档必须带可见的「sentinel only」警告）。 */
  tier: AdmissionTier;
}

/**
 * 角色库里的一条预设（`types.rs::RolePreset`，`team_role` 表；v19）。
 *
 * `approvalPolicy` / `defaultWorkspace` 是 spawn 时刻的**缺省覆盖**（显式参数 >
 * persona > 团队缺省）；`cliPreference` 只是建议，不是判据 —— 准入判据只在后端
 * 准入表里。persona 与授权（`MemberRole` 的 lead/worker）严格无关。
 */
export interface RolePreset {
  /** 角色名（主键；`team_spawn` 传这个名字，成员行快照这个名字）。 */
  name: string;
  /** 人设正文（进成员启动参数的英文文本）。 */
  preamble: string;
  /** 建议用哪个 CLI 当这个角色；`null` = 不建议。 */
  cliPreference: string | null;
  /** spawn 时未显式传审批策略时的覆盖；`null` = 落回团队缺省。 */
  approvalPolicy: ApprovalPolicy | null;
  /** spawn 时未显式传工作区时的覆盖；`null` = 落回团队缺省。 */
  defaultWorkspace: Workspace | null;
  /** 创建时间（epoch 毫秒；排序用）。 */
  createdAt: number;
}

/**
 * 角色库列表（`view.rs::RoleList`，`team_role_list` 的载荷）。
 *
 * 行数有界（`MAX_LISTED_ROLES`）：单行有界不等于载荷有界 —— 角色库只增不减，与
 * `TeamList` 同一条红线 4 纪律。`truncated` 必须被 UI 说出来（否则看起来像「就只有这些」）。
 */
export interface RoleList {
  roles: RolePreset[];
  /** 是否还有更多预设没被列出。 */
  truncated: boolean;
}

/**
 * 成员详情（`team_member_detail`，**点开一个成员才拉**）。
 *
 * # 为什么它不在 `TeamSnapshot` 里
 *
 * 花名册每行是恒定小字段，而这里带任务行 + 最多 50 条事件：放进快照就是「每次脉冲刷新
 * 都搬一遍全部成员的全部事件」（红线 4 的时间维度）。抽屉关掉就不再有任何读请求。
 *
 * `awaitingApproval` 是 `tasks` 的**子集**（AC5 待批队列）：两字段由同一遍过滤产出，
 * 前端不得自己从 `tasks` 里筛 —— 那会在「当前任务」块被折叠/截断时让待批块静默消失。
 */
export interface MemberDetail {
  /** 花名册的**同一行**（后端复用同一个构造点，不是第二份推导）。 */
  member: MemberStatusView;
  /** 该成员在飞的任务 + 它最近完成的（至多 `MAX_BOARD_TASKS` = 200 行）。 */
  tasks: TaskCard[];
  /** `tasks` 是否被截断（抽屉据此说「只显示前 N 条」）。 */
  tasksTruncated: boolean;
  /** AC5 待批队列（`tasks` 里 `state === 'awaiting_approval'` 的那几行）。 */
  awaitingApproval: TaskCard[];
  /** 最近 `MAX_MEMBER_EVENTS` = 50 条审计（**最新在前**）。 */
  events: MemberEventView[];
  /** 是否还有更早的事件没被列出。 */
  eventsTruncated: boolean;
}
