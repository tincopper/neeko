/**
 * Local 工作项（Tasks 面板的本地 provider）的领域类型。
 *
 * 与 Rust 侧 `src-tauri/src/work_items/types.rs` **一一对应**（serde camelCase），
 * 改名/加字段必须两侧同一 diff 改完 —— 这条链没有代码生成，靠约定。
 *
 * 命名裁决（design §2.1）：中文「工作项」= WorkItem；「任务」单独出现只指
 * `TeamTask`（团队任务）。所以这里不出现 `Task` 这个词。
 */

/** stage 是数据（后端下发阶段集），不是联合类型 —— 自定义阶段不应引发前端改动。 */
export type WorkItemStage = string;

/** 一条边的**驱动者**：谁能让这次流转发生（design §13）。
 *
 * 状态机的全部「自动 vs 人工」判据只在这一处。判据必须来自数据（后端下发），不能在前端
 * 写成 `stage === 'Review'` 之类名字匹配 —— 那样自定义阶段轨立刻失效。
 */
export type StageDriver = 'manual' | 'run_started' | 'run_settled';

export interface StageTransition {
  from: WorkItemStage;
  to: WorkItemStage;
  driver: StageDriver;
}

/** 阶段轨：顺序 + 允许的直接流转（相邻两两，见 design §11.5）。 */
export interface StagePlan {
  stages: WorkItemStage[];
  transitions: StageTransition[];
  /** **闸门阶段**：离开它必须人工确认，自动事件不得穿过（design §13）。 */
  gates: WorkItemStage[];
}

export type WorkItemPriority = 'p0' | 'p1' | 'p2' | 'p3';

export interface WorkItem {
  /** `wi_<uuid>` */
  id: string;
  projectId: string;
  title: string;
  body: string;
  stage: WorkItemStage;
  priority: WorkItemPriority | null;
  labels: string[];
  assignee: string | null;
  /** epoch 毫秒（与后端一致，不转 Date —— 时区是渲染层的事） */
  createdAt: number;
  updatedAt: number;
}

/** 执行方式三档（design §3.4）。本期只产出 `single`。 */
export type RunMode = 'single' | 'team' | 'flow';

/** 快照状态。`unknown` 是合法值：执行域里已经查不到了，不能伪装成 `failed`。 */
export type RunState = 'queued' | 'running' | 'awaiting' | 'done' | 'failed' | 'unknown';

export type RunRefKind = 'session' | 'team' | 'flow';

/** 指针：真相源在执行域，这里只够跳转与反查。 */
export interface RunRef {
  kind: RunRefKind;
  id: string;
  /** team 的 taskId 等次级定位；其余为 null。 */
  sub: string | null;
}

export interface WorkItemRunSnapshot {
  /**
   * 抓取时的状态快照。
   *
   * **`single` 档不是 UI 权威**：那条执行的实时状态由 live-sessions 提供（`utils/runStatus.ts`
   * 的 `runDisplayState` 负责仲裁）。本字段在 `single` 档仅供审计 / 诊断，不要拿它渲染状态 ——
   * 那会造出第二份真相（同一事实两个表示点）。
   */
  state: RunState;
  /** 原域文案（如「空闲 ⚠ 未声明」），≤ 120 字符。 */
  label: string;
  capturedAt: number;
}

/** 一次执行记录。**快照只是缓存**：任何「做完了没有」的判定回执行域查。 */
export interface WorkItemRun {
  /** `run_<uuid>` */
  id: string;
  workItemId: string;
  mode: RunMode;
  ref: RunRef;
  snapshot: WorkItemRunSnapshot;
  createdAt: number;
}

/**
 * `recordWorkItemRun` 的入参（`work_item_run_record`）。
 *
 * # 为什么 `refId` 在 `single` 档是**终端 tab id**
 *
 * PTY session id 在 tab 挂载时才生成，应用重启 / 终端重建后就不复存在了 —— 拿它当定位点，
 * 执行记录会指向一个不存在的会话。而 tab id 是我们自己 mint 的（`generateTerminalTabId()`），
 * 用户可见、`activateTab` 能定位、与 tab 同生共死（关掉就失效，UI 会如实置灰），适合做
 * 「跳回去」的锚点。`ref` 的字段形状不变，语义在这里收窄。
 *
 * # 本期只有 `mode = 'single'`
 *
 * 后端拒绝 `team` / `flow`（两档还没有写入方）。类型里保留三档，是因为读侧（详情面板的
 * mode 徽标）要能渲染历史记录；**写入面**只有 single。
 */
export interface RecordWorkItemRunParams {
  workItemId: string;
  mode: RunMode;
  refKind: RunRefKind;
  /** `single` 档 = 终端 tab id（见上方说明）。 */
  refId: string;
  /** 域内二级定位（团队的 `taskId` 等）；空 = 没有。 */
  refSub?: string | null;
  /** 抓取到的状态 —— 快照，不是判定。 */
  runState: RunState;
  /** 原域文案（如 agent 名），后端截到 120 字符。 */
  label: string;
}

export interface CreateWorkItemParams {
  projectId: string;
  title: string;
  body?: string;
  stage?: WorkItemStage;
  priority?: WorkItemPriority;
  labels?: string[];
  assignee?: string;
}

/**
 * 注意**没有** `stage`：改阶段只能走 `transitionWorkItem`，
 * 否则「不可跨阶段流转」这条规则可以被一次改名请求绕过。
 *
 * # 清空语义（跨端契约，后端 `UpdateWorkItem` 的文档同口径）
 *
 * Tauri 扁平解码区分不了「没传」与「传了 null」（两者都落 `Option::None`），
 * 所以清空用**空值**表达：
 *
 * | 字段 | `undefined` | 空值 |
 * | --- | --- | --- |
 * | `priority` | 不改 | `''` = 清空 |
 * | `assignee` | 不改 | `''` = 清空 |
 * | `labels` | 不改 | `[]` = 清空 |
 * | `title` | 不改 | `''` = **拒绝**（必填） |
 * | `body` | 不改 | `''` = 清空正文 |
 *
 * `priority` 的联合类型因此必须包含 `''` —— 把它写成封闭的 `'p0'…'p3'` 会让
 * 「清空优先级」在类型层就发不出去，编辑对话框只能默默不生效。
 */
export interface UpdateWorkItemParams {
  id: string;
  title?: string;
  body?: string;
  /** `''` = 清空。 */
  priority?: WorkItemPriority | '';
  /** `[]` = 清空。 */
  labels?: string[];
  /** `''` = 清空。 */
  assignee?: string;
}

// ═══════════════════════════════════════════════════════════════════
// 派给团队（`work_item_team_dispatch` / `work_item_team_refresh`）
// ═══════════════════════════════════════════════════════════════════

/**
 * `work_item_team_dispatch` 的入参（镜像 Rust 侧 `DispatchRequest` 的线上键）。
 *
 * # 为什么指令文本由**前端**拼
 *
 * `initialPrompt` 就是 [`renderWorkItemInstruction`](./utils/workItemInstruction.ts) 的输出 ——
 * 单 Agent 与团队两档必须交出去**同一段意图文本**。在后端另写一份渲染，会让「同一个工作项
 * 派给 agent 与派给团队拿到的描述不同」，而两个界面都看不出差别。
 *
 * # 为什么带 `projectPath` + `workspaceWorktree`
 *
 * 团队根是执行落点、`(projectId, workspaceWorktree)` 是身份 —— 两者都来自**同一个激活单元**，
 * 不由后端从 work item 反推（工作项不存路径）。第 8 章「单一派生点」的同一只纪律。
 */
export interface DispatchWorkItemToTeamParams {
  workItemId: string;
  /** 工作项所属项目（后端会校验它确实是这条工作项的项目）。 */
  projectId: string;
  /** 队长 CLI（来自 `team_launchable_agents(role=lead)` 的候选）。 */
  agentId: string;
  /** 团队根（执行落点，绝对路径）。 */
  projectPath: string;
  /** 同一个工作区的工作树分量；`null` = 主 checkout。 */
  workspaceWorktree?: string | null;
  /** 团队显示名；`null` = 后端取工作区目录名。 */
  teamName?: string | null;
  /** 交给队长的第一段用户上下文（工作项指令，见上）。 */
  initialPrompt: string;
}

/**
 * 「铺满中心区」的布局控制面（`AppCenter` → wrapper → 面板 → header 同一条链）。
 *
 * 收成一个接口的原因：这组 props 曾在 4 个文件里各抄一遍（含三段几乎相同的注释），
 * 而它们描述的是**同一件事** —— 铺满状态的所有者是中心区，feature 只转发。
 */
export interface TasksLayoutProps {
  /** 当前是否为铺满态（决定图标与 accessible name）。 */
  maximized?: boolean;
  /** 工作区有真内容才允许铺满 —— 无内容时看板已自动全宽，切换入口无意义。 */
  canMaximize?: boolean;
  /** 铺满 / 还原切换；缺省时入口不渲染（没有 handler 的按钮是死按钮）。 */
  onToggleMaximize?: () => void;
}

/**
 * 团队记录的**可寻址身份**（打开团队面板要它）。
 *
 * 来自团队域（`Team` 行），不是从「当前激活项目」推的：用户派完活再切项目时，后者会把面板
 * 与终端落到另一棵树下面。
 */
export interface TeamRunTarget {
  teamId: string;
  teamName: string;
  /** `''` = v16 之前的旧行（前端按「不知道」处理）。 */
  projectId: string;
  /** `null` = 主 checkout。 */
  workspaceWorktree: string | null;
}

/**
 * 一次「派给新团队」的结果。
 *
 * `run` 为 `null` 只可能是**记录没写上**：那时团队仍在跑（`teamId` 照常给出），
 * `warning` 说明账为什么没记上。这种部分成功不能压成「失败」—— 用户唯一的补救路径是去团队
 * 面板看那个队。
 */
export interface WorkItemTeamDispatchResult {
  teamId: string;
  teamName: string;
  leadAgentId: string;
  run: WorkItemRun | null;
  /** 部分成功的可读说明（投递失败 / 记录失败）；`null` = 一切正常。 */
  warning: string | null;
}

/**
 * 刷新一条 team 执行记录的结果。
 *
 * `target` 为 `null` = 团队已不可查（被删）—— 同一时刻 `run.snapshot.state === 'unknown'`。
 */
export interface TeamRunRefreshResult {
  run: WorkItemRun;
  target: TeamRunTarget | null;
}
