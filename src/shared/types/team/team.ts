/** 团队本体与配置面：`Team` / `TeamConfig` / `TeamDefaults` / `TeamOptions` · 列表行 · 快照 · 关闭回包。 */

import type { ProjectId } from '@/shared/utils/workspaceRef';

import type { ApprovalPolicy, TeamState, Workspace } from './enums';
import type { MemberStatusView } from './member';
import type { TaskCard } from './task';

/**
 * 团队行（`TeamSnapshot.team`）。
 *
 * 后五个字段是**团队组成配置**（`types.rs::Team` 的五个配置列，判据见
 * `team_serialises_its_configuration_as_camel_case_keys`）。建队时由 `TeamConfig` 写入，
 * 之后由 `team_options` 读回来 —— 面板展示的永远是解析后的形态（[`TeamDefaults`]）。
 */
export interface Team {
  id: string;
  name: string;
  /** 队长的 agent id（`AgentConfig.id`）。 */
  leadAgentId: string;
  /** 团队根工作区（后端**已规范化**的绝对路径）。 */
  projectPath: string;
  /**
   * 拥有这个团队**执行环境**的项目 id（`types.rs::Team::project_id`）。
   *
   * 与 `projectPath` 是**两个事实**，不要互相顶替：路径是工作区根（可以是落在项目目录
   * 之外的 worktree），id 是环境归属。消费侧最典型的一处是「打开成员终端」—— 终端 tab
   * 按 `(projectId, 工作区)` 落键，用**激活项目**顶替会让用户切项目后把 tab 登记到另一棵
   * 树下面（进程接得上，登记错位）。
   *
   * **空串 = v16 之前建的行**（那时环境只能靠路径前缀猜），不是「没有项目」：
   * 写入路径对空 id 直接拒绝，所以空只可能来自旧库。
   *
   * 类型是 `ProjectId`（与 `shared/types/project.ts` 同一口径）：后端给的 id 到了 IPC 边界
   * 就是项目身份，消费侧不该再拿裸 `string` 去和激活项目比较 —— 裸串能赋给任何字段，
   * 「用激活项目顶替团队自己的项目」这类错误在类型层面就没有摩擦力。
   */
  projectId: ProjectId;
  /**
   * 团队所在工作区的**工作树维度**（`(projectId, workspaceWorktree)` 合成工作区身份）。
   *
   * `null` = **主 checkout**（项目根本身），不是「未知」。v23 之前建的行也没有这一维 ——
   * 那些行只能退回 `projectPath` 当工作区根。
   *
   * 与 `projectPath` 的关系：后者是身份在宿主机上的**落地路径**（已规范化），前者是身份本身。
   * 两个分量叉开（根指向工作树、身份写主仓）会让团队的 `session_cursors.workspace_key`
   * 落到另一棵树下 —— 侧栅分组与「历史归属」正是靠它们精确相等。
   */
  workspaceWorktree: string | null;
  createdAt: number;
  /**
   * 用户封存时刻（epoch 毫秒）；`null` = 未封存（可恢复）。
   *
   * 与 [`state`] 是同一件事的两个面：`state` 是机器判据，这里是可展示的时刻。
   * 旧名 `closedAt`（`closed` 同时被读成「进程关了」）。
   */
  sealedAt: number | null;
  state: TeamState;
  /**
   * 允许被 `team_spawn` 选中的 CLI（`agentId`）。**空 = 不限制**，不是「一个都不许」
   * （读侧必须解析成实际池子，见 [`TeamDefaults.allowedAgentIds`]）。
   */
  allowedAgentIds: string[];
  /** 成员未传 `model` 时的缺省；`null` = 用该 CLI 自己的默认。 */
  defaultModel: string | null;
  /** 成员未传 `workspace` 时的缺省。 */
  defaultWorkspace: Workspace;
  /** 成员未传 `approvalPolicy` 时的缺省。 */
  defaultApprovalPolicy: ApprovalPolicy;
  /** 成员上限（**不含队长**），合法区间 `1..=8`。 */
  maxMembers: number;
}

/**
 * 团队配置的**解析结果**（`team_options` 载荷的一半，真相源 `options.rs::TeamDefaults`）。
 *
 * 与 [`TeamConfig`] 的差别只有一个但很关键：这里的 `allowedAgentIds` **永远是解析后的实际
 * 池子**（空池已展开成本机全部可启动 CLI），而 `TeamConfig` 里的空数组是「不限制」这个
 * **配置意图**。把两者混用，读侧就会把「没限制」读成「一个都不许」。
 */
export interface TeamDefaults {
  /** 解析后的实际池子（按 `agentId` 排序、去重；空池已展开）。 */
  allowedAgentIds: string[];
  /** 缺省模型；`null` = 该 CLI 自己的默认。 */
  defaultModel: string | null;
  /** 缺省工作区。 */
  defaultWorkspace: Workspace;
  /** 缺省审批策略。 */
  defaultApprovalPolicy: ApprovalPolicy;
  /** 缺省角色名（`null` = 无人设；存在性由 spawn 时的后端判 —— 角色库可编辑）。 */
  defaultPersona: string | null;
  /** 成员上限（不含队长）。 */
  maxMembers: number;
  /** 当前成员数（**不含队长**）。 */
  memberCount: number;
}

/**
 * 团队配置面（`team_options` 的载荷，真相源 `options.rs::TeamOptions`）。
 *
 * 两个出口同形：`teamId = null` → 建队前的「本机目录」，`teamId = Some(id)` → 该队的
 * 实际配置。面板的默认值**只能**来自这里 —— 在前端写死 4 / `shared` / `queue` 就是第二份
 * 默认值，后端一改就漂移（且漂移是静默的）。
 */
export interface TeamOptions {
  /**
   * 实际可用的成员 CLI（已按池子过滤）。行类型与 `team_launchable_agents` 同一个 wire
   * 形状；`refusal` 恒为 `null`（能启动是这个列表的定义），保留那一列是为了让面板对两处
   * 候选**只写一份**渲染逻辑。
   */
  members: LaunchableAgent[];
  /** 该队配置**解析后**的形态（空池已展开、默认值已就位）。 */
  defaults: TeamDefaults;
}

/**
 * 建队时的团队配置**入参**（`start_team_session` 的 `config`，真相源 `types.rs::TeamConfig`）。
 *
 * 字段全部可选且与 [`Team`] 的五个配置列同名同义：**缺省即后端默认**。所以面板只该传
 * 它真的改过的那几项 —— 把 `TeamDefaults` 原样回传就等于把后端默认值抄成前端常量。
 */
export interface TeamConfig {
  /** 允许被 `team_spawn` 选中的 CLI（**空/省略 = 不限制**）。 */
  allowedAgentIds?: string[];
  /** 缺省模型（省略 = 用各 CLI 自己的默认）。 */
  defaultModel?: string | null;
  /** 缺省工作区。 */
  defaultWorkspace?: Workspace;
  /** 缺省审批策略。 */
  defaultApprovalPolicy?: ApprovalPolicy;
  /** 缺省角色名（必须是角色库里已有的名字；省略 = 无人设）。 */
  defaultPersona?: string | null;
  /**
   * 成员位的角色预设（面板池位下拉）：agent_id → persona 名。
   *
   * 后端解析链：队长显式参数 > **roleHints** > `defaultPersona` > 无人设 ——
   * 面板给每个池位挑好角色，队长 spawn 时一字不提，后端也按预设注入人设。
   */
  roleHints?: AgentRoleHint[];
  /** 成员上限（不含队长），`1..=8`。 */
  maxMembers?: number;
}

/** 一条成员位角色预设（`types.rs::AgentRoleHint`，v20）。 */
export interface AgentRoleHint {
  /** 哪个 CLI（`AgentConfig.id`）。 */
  agentId: string;
  /** 用哪个角色（角色库 `RolePreset.name`）。 */
  persona: string;
}

/** 面板快照（`team_snapshot`）—— 面板渲染的**唯一**数据源。 */
export interface TeamSnapshot {
  team: Team;
  /**
   * 成员数（**后端口径**：不含队长、含已退出的成员）。
   *
   * 与 `TeamSummary.memberCount` / `TeamStatusView.memberCount` **同一个访问器**
   * （`TeamManager::member_count`）：同一个队只有这一个成员数。曾经面板头数
   * `members.length`（含队长）、列表行用这个字段，于是列表写 3、点进去写 4。
   */
  memberCount: number;
  members: MemberStatusView[];
  /** 任务板列（后端至多 `view::MAX_BOARD_TASKS` = 200 行）。 */
  tasks: TaskCard[];
  /** 任务行是否被上界截断（面板据此显示「只显示前 N 条」）。 */
  tasksTruncated: boolean;
}

/**
 * 一个 CLI 的**启动可行性**（`team_launchable_agents`，真相源是
 * `src-tauri/src/agent/team/admission.rs` 的 `LaunchableAgent` / `launch_refusal`）。
 *
 * 为什么它是数据而不是 UI 的判断：
 *
 * - 「能不能起来」是三个输入的函数（技能面 / MCP 注入档 / 凭证路），其中两个今天还在变；
 * - 它与 `team_spawn` / `start_team_session` 的拒绝**同一份判据**。前端另写一份
 *   （哪怕是「`enabled` 且有 `command`」这种看起来最无害的筛法）必然漂移，
 *   而漂移的表现是「用户点到必然失败的按钮」或「明明能跑的成员被置灰」。
 *
 * 覆盖准入表里的**每个** CLI，包括不在表里的（`dsh` / 用户自定义）—— 后者也有
 * `refusal`，内容是「不在准入表，已准入的是哪些」。
 */
export interface LaunchableAgent {
  /** `AgentConfig.id`。 */
  agentId: string;
  /** `null` = 现在能拉起队长/成员；`Some(理由)` = 置灰理由（人读，已含注入方式 / 缺什么）。 */
  refusal: string | null;
}

/** 团队变更事件（`AGENT_TEAM_EVENT`）的载荷：**失效脉冲，只有代数**。 */
export interface TeamPulse {
  /** 写之后的团队代数（单调递增）。它不含团队 id —— 触发器里不放语义。 */
  rev: number;
}

/**
 * 团队列表的一条（`team_list` 的载荷，真相源 `view.rs::TeamSummary`）。
 *
 * # 为什么它**不是** [`Team`] 的裁剪版
 *
 * 这是**选队**用的行，不是「某一个队的视图」：它只有「够不够让我决定点开」的信息。
 * 花名册与任务行不在这里（要看内容用 `teamId` 去拉 `team_snapshot`）—— 那正是红线 4 的
 * 结构性落点：app 重启会把历史团队全部 hydrate 回来，列表每多一列就是给「重开自己的队」
 * 这件事多传一份用不上的数据。
 */
export interface TeamSummary {
  /** 团队 id（下一步的入口参数）。 */
  teamId: string;
  /** 用户可读名字。 */
  name: string;
  /** 团队状态：`open` 可派活可恢复 / `closing` 关到一半 / `sealed` 只读快照。 */
  state: TeamState;
  /** 团队根（后端**已规范化**的绝对路径）。 */
  projectPath: string;
  /**
   * 拥有这个团队**执行环境**的项目 id（与 `Team.projectId` 同源）。
   *
   * 与 `workspaceWorktree` 合起来是该团队的单元身份（经 `WorkspaceSession.key()` 铸造）：
   * 侧栏靠它把团队行挂到正确的单元下。**空串** = v16 之前的旧行 —— 侧栏**不渲染**它
   * （挂到哪都是猜），与 `team_list(projectId)` 的过滤口径一致。
   */
  projectId: string;
  /** 团队所在的工作树；`null` = 主 checkout（与 `WorkspaceSession.worktreePath` 同形）。 */
  workspaceWorktree: string | null;
  /** 队长用哪个 CLI。 */
  leadAgentId: string;
  /**
   * 队长**成员行**的 id；`null` = 该队没有队长行（数据缺陷，不是“没有队长”这个正常状态）。
   *
   * 侧栏用它与会话归属（`SessionAttribution.memberId`）求交以认出“活着的队长会话”。
   * 真相源是 `team_member.role == lead` —— 会话层不存队长身份（红线 17）。
   */
  leadMemberId: string | null;
  /** 建队时间（epoch 毫秒）。 */
  createdAt: number;
  /** 用户封存时刻；`null` = 未封存（可恢复）。 */
  sealedAt: number | null;
  /**
   * 成员数（**不含队长、含已 `offline` 的成员**）。
   *
   * 与 `team_options` 的「还能加几个」同源：已关闭的成员仍占名额，所以这里刻意**不**改成
   * 「只数活着的」—— 那样同一个队会有两个成员数，而偏差只在「刚好卡在上限」时显形。
   */
  memberCount: number;
  /** 板上任务总数。 */
  taskTotal: number;
  /** 未终结的任务数（`pending`/`claimed`/`in_progress`/`awaiting_approval`/`proposed`）。 */
  taskOpen: number;
  /** 已完成的任务数。 */
  taskDone: number;
}

/**
 * 寻址**一个团队**所需的最小事实：id + 显示名。
 *
 * # 为什么这是一个具名类型，而不是各处写 `Pick<TeamSummary, 'teamId' | 'name'>`
 *
 * 「对一个队做一件事」（关闭 / 删除 / 二次确认）需要的正是这两样：id 用于寻址，名字**只**
 * 用于提示文案。这个形状被 5 个组件的 props 与 2 个纯函数的生产者共用，写 7 遍
 * `Pick<TeamSummary, …>` 的地方一旦有人加一个字段（比如带上 `state` 好让文案更准），
 * 就会只有一半的调用点跟着变 —— 而 TypeScript 不会报错（宽的结构可以赋给窄的）。
 *
 * 叫 `TeamRef` 而不是「关闭意图」那类名字：它描述的是**指代关系**，不是某一次动作。
 * 关闭与删除共用同一个指代；让类型名绑在某一个动作上，第二动作出现时就得改名或者造别名。
 */
export type TeamRef = Pick<TeamSummary, 'teamId' | 'name'>;

/**
 * 团队列表（`team_list` 的载荷，真相源 `view.rs::TeamList`）。
 *
 * `createdAt` 倒序（同毫秒按 id 升序 —— 排序在后端，前端**不重排**：面板每次重取都换一个
 * 顺序会让「上次那一行」找不回来）。
 */
export interface TeamList {
  /** 最近的团队（至多 `view::MAX_LISTED_TEAMS` = 50 行）。 */
  teams: TeamSummary[];
  /** 是否还有更早的团队没被列出（面板据此显示「只显示最近 50 个团队」）。 */
  truncated: boolean;
}

/**
 * `team_close` 的返回（真相源 `commands.rs::ClosedReply`）—— **扁平**，不背 MCP 的工具信封。
 *
 * # 失败面不在这个形状里
 *
 * 有成员关不掉时后端**整次调用以 `Err` 结束**（错误文本已逐个点名），团队停在 `closing`。
 * 所以成功路径上 [`ClosedReply.membersFailed`] 恒为空 —— 它保留在类型里是因为 MCP 侧的
 * `ToolReply::Closed` 有这一列，两面同一个形状便于排查，不是因为面板要读它。
 */
export interface ClosedReply {
  /** 被关闭的团队。 */
  teamId: string;
  /** 单成员关闭的目标；整队关闭为 `null`。 */
  memberId: string | null;
  /** **本次真的关掉的**成员。 */
  membersClosed: string[];
  /**
   * 关不掉的成员与原因。成功路径恒空（见上面的模块注释）。
   *
   * Rust 侧是 `Vec<(String, String)>` ⇒ JSON 是**二元数组** `[[memberId, reason], ...]`，
   * 不是 `{ memberId, reason }` 对象。写成对象就是前端凭空造了一个后端不存在的形状。
   */
  membersFailed: [string, string][];
  /** 执行后的真实团队状态（整队成功 = `closed`；有成员关不掉 = `closing`）。 */
  teamState: TeamState;
  /**
   * 诚实面（后端原文，英文）：`graceful` 未兑现、队长自身 PTY 不由本次关闭、
   * worktree 一律保留。**面板的确认文案必须与这里同口径** —— 前端不许自造承诺。
   */
  notes: string[];
}

/** `start_team_session` 的返回：队长能行动的三样（队 / 成员 / 落脚的终端）。 */
export interface TeamSession {
  teamId: string;
  /** 队长成员 id（`lead@{team}`）。 */
  memberId: string;
  /** 队长 PTY 的会话 id；前端据此接管那个终端（`existingSessionId`）。 */
  terminalId: string | null;
  /** 队员 MCP 配置里要连的端点（与执行层同源，便于排查）。 */
  endpointUrl: string;
  /**
   * 队长的 agent（`AgentConfig.id`）。
   *
   * **随建队响应一起回**（不从快照里找）：队长 tab 的图标不能依赖「快照先落地」这个
   * 时序 —— 否则第一帧永远是通用终端图标。
   */
  leadAgentId: string;
}
