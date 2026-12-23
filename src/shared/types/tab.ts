// ─── Tab Types ──────────────────────────────────────────────────────────────
import type { ProjectId, WorkspaceSession } from '@/shared/utils/workspaceRef';

import type { ExternalArchiveLocator, FileContent, FileOrigin } from './file';
import type { DiffSource, ViewMode, CommitFileChange } from './git';
import type { ConversationMeta } from './session';

export type TabKind =
  | 'terminal'
  | 'team-board'
  | 'team-task'
  | 'file'
  | 'diff'
  | 'html-preview'
  | 'conversation'
  | 'prDetail'
  | 'web-agent'
  | 'agent-chat'
  | 'browser';

export interface TerminalTabData {
  kind: 'terminal';
  agentId: string | null;
  /**
   * PTY 会话 id（后端铸造）。
   *
   * 侧栏 ↔ tab 的**唯一映射键**：侧栏会话行来自 live-sessions 注册表（不依赖打开的 tab），
   * 点一行要能命中它的 tab。
   *
   * 注：曾经还有个 `status: 'Idle' | 'Running' | 'Failed'` —— 它只在自动启动 agent 命令时
   * 写一次、全仓无读者，是「视图持有状态副本」的活标本。状态现在只来自注册表。
   */
  ptySessionId?: string;
  taskCommand?: string;
  taskConfigId?: string;
  rebuildKey?: number;
  /**
   * 「这条 tab 是从哪条已结束的会话恢复来的」。
   *
   * PTY 创建成功后由 `TerminalView` 消费一次：让新会话**继承**旧会话的标题与「已使用」
   * 标记，旧条目随即退场（`adopt_live_session`）。
   *
   * 不继承的话，新会话要等用户敲第一条输入才会被侧栏列出 —— 表现是「点了恢复，
   * 那一行反而消失了」。
   *
   * **不清理**：`adopt` 对已消失的 `from` 是 no-op（幂等），所以 tab 重建时再消费一次
   * 也没有副作用；而 `updateTab` 的 merge 把 `undefined` 读作「保持原值」，本来也清不掉。
   */
  resumeFromSessionId?: string;
  /**
   * 「接回这条**还活着**的会话」：关 tab 时选了「后台运行」，点击侧栏会话行重建的 tab
   * 带着它。`TerminalViewBase` 见到就跳过 createSession，改用 `attach`。
   *
   * 与会话已结束时的 `resumeFromSessionId`（继承 + `--resume`）是两条路，不能合并：
   * 一个接现有进程，一个起新进程。
   */
  attachSessionId?: string;
  /**
   * 「这条 tab 起来后要把这段文本作为**第一条用户消息**交给 agent」。
   *
   * 用在没有交互式 prefill 参数的 CLI 上（`pi` / `claude` 那类只有 headless `-p` 的）：
   * 本字段让终端域先照常拉起 agent TUI（`buildAgentCommand`），再把这段文本按
   * bracketed paste 写进去 + 单独回车提交。
   *
   * **一次性**（`clear` 规则）：`TerminalViewBase` 消费后显式清空。不清的话，tab 重挂载
   * （切走再切回、pane 重建）会把同一条指令**再发一次** —— 那在对话里就是一条重复指令。
   */
  initialPrompt?: string;
}

/**
 * 团队看板 / 分配图的**中央 tab**（300px 的 dock 列装不下整张板）。
 *
 * # 数据面是 teamStore，不是本 tab
 *
 * tab 只携带「打开哪支队、默认哪个视图」；快照仍由 `teamStore` 持有（唯一数据面，
 * 面板与中央 tab 是同一支队伍的两个视图）。中央 tab 挂载时若 store 不在这支队上，
 * 会 `openTeam` 把 store 拉回来（面板同步切过去 —— 同一事实，两个观察位）。
 */
export interface TeamBoardTabData {
  kind: 'team-board';
  /** 团队 id（`tm_*`）。 */
  teamId: string;
  /**
   * 展示名（建 tab 时快照）。
   *
   * **会跟随改名**：`app/dock/wrappers/teamRenameTabs.ts` 在 `team_rename` 成功后重写标题与
   * 本字段（两处一起写，否则标题新 / 数据旧）。`teamId` 才是地址，本字段只用于展示。
   */
  teamName: string;
  /** 默认视图：看板 / 分配图。 */
  view: 'board' | 'flow';
}

/**
 * 团队**任务详情**的中央 tab（markdown 渲染 + 步骤轨迹；替代旧的底部抽屉）。
 *
 * 地址只带（teamId, taskId）：详情是**点开才拉**的载荷（红线 4），tab 挂载时
 * 自己发 `team_task_detail`，不进任何 store —— 关 tab 即弃，无缓存失效问题。
 */
export interface TeamTaskTabData {
  kind: 'team-task';
  /** 团队 id（任务 id 只在队内唯一 —— 两列一起寻址，C23）。 */
  teamId: string;
  /** 任务 id（`t{n}`）。 */
  taskId: string;
  /** tab 标题（`t1 · <任务标题>`，建 tab 时快照）。 */
  label: string;
}

export interface FileTabData {
  kind: 'file';
  filePath: string;
  fileName: string;
  /**
   * **回写快照**（C2）：非受控编辑器在空闲 / 卸载 / 保存前才把它与视图同步，
   * 不再是「每键最新」。需要实时文本请读 EditorView（`getEditorView`）。
   */
  content: FileContent;
  isDirty: boolean;
  /**
   * 已保存基线（C2）：打开 / 重载 / 保存成功时的内容。脏标记 = `content !== savedContent`。
   * 缺省（历史 tab / 未迁移构造点）视为「打开即基线」，读取一律走 `savedBaselineOf`。
   */
  savedContent?: string;
  /**
   * 外部写入计数（C2）：编辑器回写**不**递增；打开 / 重载 / LSP 写入递增。
   * 保存成功走 `commitSavedContent`，**同样不递增**（否则会回退写盘期间的新输入）。
   * 已挂载的编辑器据此把新文本推入视图，避免回写回环。
   */
  contentRevision?: number;
  externallyModified?: boolean;
  initialPreviewMode?: 'preview' | 'source';
  isUntitled?: boolean;
  untitledName?: string;
  /** 只读 tab（如 LSP 跳转打开的项目外定义文件）：不可编辑、不进入保存流程。 */
  readOnly?: boolean;
  /** 外部文件来源标识（仅展示；项目内文件无此字段）。 */
  origin?: FileOrigin;
  /**
   * LSP 虚拟文档 uri（如 jdtls 的 `jdt://` 类文件）：tab 的 filePath 是展示路径
   * （`jdt:/<module>/…/<Name>.java`，供面包屑/高亮），而 LSP 请求（definition/hover/
   * completion）必须携带此原始 uri，jdtls 才能定位其模型中的 IClassFile。
   */
  virtualUri?: string;
  /**
   * 归档源码定位地址（External Libraries 树定位用）：`archivePath` 是树上可见的归档
   * 节点（JDK `src.zip` / Maven binary jar），`entryPath` 是相对归档根的条目路径。
   * 与 `origin` 分工：`origin` 只做展示/分类，本字段只做树定位。
   */
  externalArchive?: ExternalArchiveLocator;
}

export interface DiffTabData {
  kind: 'diff';
  filePath: string;
  fileName: string;
  diffSource: DiffSource;
  initialMode?: ViewMode;
  combined?: boolean;
  combinedFiles?: CommitFileChange[];
  scrollToPath?: string;
}

export interface HtmlPreviewTabData {
  kind: 'html-preview';
  filePath: string;
  fileName: string;
}

export interface ConversationTabData {
  kind: 'conversation';
  conversationId: string;
  agentId?: string;
  conversationMeta?: ConversationMeta;
  onResume?: (meta: ConversationMeta) => void;
}

export interface PRDetailTabData {
  kind: 'prDetail';
  projectId: ProjectId;
  prNumber: number;
  prTitle: string;
  prState: string;
  prBody: string | null;
  prAuthor: string;
  prCreatedAt: string;
  prUrl: string;
  prHeadRef: string;
  prBaseRef: string;
  comments?: import('./git').PRComment[];
}

export interface BrowserTabData {
  kind: 'browser';
  /** 初始导航 URL（空 = 等待用户在地址栏输入）。 */
  url: string;
  /** 当前页面 favicon URL（用于 tab 图标展示；可能为空）。 */
  favicon?: string;
}

/**
 * Composer 富文本草稿的 JSON 节点（Tiptap `editor.getJSON()` 产物的最小结构声明）。
 *
 * chip 节点的属性语义（哪个 attr 是命令名 / 文件路径）由 agent-chat 的
 * `editorSchema.ts` 定义；这里只需要「能落盘、能恢复、能被 docToPromptText 遍历」。
 */
export interface ComposerDocNode {
  type: string;
  attrs?: Record<string, unknown>;
  content?: ComposerDocNode[];
  text?: string;
  marks?: { type: string; attrs?: Record<string, unknown> }[];
}

/** Composer 富文本草稿的文档根（Tiptap doc 的 JSON 形状）。 */
export interface ComposerDocJson {
  type: 'doc';
  content?: ComposerDocNode[];
}

/**
 * 一条「用户还没发出去」的 prompt 投递意图（运行中排队）。
 *
 * **快照**而非引用：`files` / `skills` / `agent` / `model` / `workspace` 都在入队那一刻
 * 捕获，回合结束后不得从「当时的 composer / 选择器」重新读取 —— 用户可能已经改了它们。
 *
 * `workspaceKey` 由唯一铸造点（`WorkspaceSession#key`）给出：队列项因此只属于一个
 * 执行地址，切换 agent / workspace 时不会被自动转投到新会话。
 */
export interface AgentChatQueuedPrompt {
  id: string;
  text: string;
  files: string[];
  skills: string[];
  agentId: string;
  modelId?: string;
  workspaceKey: string;
  status: 'queued' | 'paused' | 'failed';
  /** 仅 `failed` 携带：发送失败 / 能力不足 / 地址不匹配的原因。 */
  error?: string;
}

export interface AgentChatTabData {
  kind: 'agent-chat';
  /** 当前选中的 agent ID（如 deepseek-harness、opencode）。 */
  agentId?: string;
  /** 会话 ID（用于恢复）。 */
  sessionId?: string;
  /**
   * 用户选中的模型 id（`ModelInfo.id`）。
   *
   * # 为什么必须持久化到 tab data
   *
   * `useAgentChat` 的 `selectedModel` 是组件局部 state，而 `PaneContent` 只渲染
   * `activeTab` —— 切到别的 tab 就卸载，切回来重新挂载时它是 `null`。此时
   * `useSelectedModelSync` 会落到 `models[0]`（agent 下发的首选），**不是**用户
   * 上次选的那个。
   *
   * 会话内 `configOptions.current_value` 看似能救，但它只在 `ready` 时可信，且
   * 静默会话重建期间拿不到 —— 用户看到的是「切个 tab 我的模型就变了」。
   *
   * 只存 id：`name` / `group` 等展示字段由列表按 id 反查，避免存一份会过期的快照。
   */
  modelId?: string;
  /** Histor 恢复目标：conversation 域的会话 id（拉取历史渲染）。 */
  resumeConversationId?: string;
  /** Histor 恢复目标：agent 原生会话 id（agent_chat_resume 接续写入）。 */
  resumeNativeSessionId?: string;
  /**
   * 这条 chat 所代表的 **conversation 域会话 id**（`ConversationMeta.id`，形如 `pi:abc123`）。
   *
   * 与 `resumeConversationId` 的区别：后者是**一次性恢复目标**，绑定成功后必须清空
   *（否则重挂载会再恢复一次）；本字段是**持久来源**，创建即写入、永不清理。
   *
   * 少了它，恢复完成的 tab 就再也认不出自己来自哪条历史会话：侧栏每点一次
   *「Open in Agent Chat」都新建一条（2026-12 回归），删除时也认不出那条正在跑的会话。
   */
  conversationId?: string;
  /**
   * 侧栏会话行**重建**时写入的来源 id（`SessionView.sessionId`）。
   *
   * 会话进程已结束时，点侧栏那一行会新建一个空 Agent Chat tab。没有这个标记，
   * 重建出来的 tab 在首轮消息前没有 `sessionId`，再点同一行就又建一个 —— 连点 N 次
   * 得到 N 个空聊天页。它只用于点击去重，**不参与**续写 / 恢复身份。
   */
  sourceSessionId?: string;
  /**
   * Composer 富文本草稿（Tiptap 文档 JSON，含 chip token）。mount / 切 tab 时
   * `setContent` 恢复一次；`onUpdate` 只出不进（受控回环单向闸门，composer 任务
   * design §4）。显式写 `undefined` = 清空草稿。
   */
  composerDoc?: ComposerDocJson;
  /**
   * 外部投递的一次性 prompt（编辑器选中 AI 动作）。被 composer 消费后清空。
   *
   * `nonce` 让消费幂等：StrictMode 双挂载 / 并发消费者读到同一条时，只有与当前
   * store 值 `nonce` 相同的那次才执行，执行后清空。可选的字段，旧持久化 tab data
   * 没有它 → 无影响。
   */
  pendingPrompt?: AgentChatPendingPrompt;
  /**
   * 本 tab 的 prompt 队列（运行中提交的投递意图，FIFO 消费）。
   *
   * 它是**UI 投递意图**，不是后端会话状态的镜像：会话是否还活着由后端
   * live-sessions 快照决定。放在 tab data 是为了切 tab / 重挂载仍可见；
   * editorStore 不持久化，因此应用重启不会重放未发送的 prompt（本迭代明确不做）。
   */
  queuedPrompts?: AgentChatQueuedPrompt[];
}

/** 投递给 agent-chat composer 的一次性 prompt。 */
export interface AgentChatPendingPrompt {
  text: string;
  /** true = 消费时立即提交；false = 只预填。 */
  autoSend: boolean;
  /** 投递身份（幂等判据，每次投递唯一）。 */
  nonce: string;
}

export type TabData =
  | TerminalTabData
  | TeamBoardTabData
  | TeamTaskTabData
  | FileTabData
  | DiffTabData
  | HtmlPreviewTabData
  | ConversationTabData
  | PRDetailTabData
  | BrowserTabData
  | AgentChatTabData;

/**
 * Tab 的领域归属（P4 层级归位）：`App → Project → Workspace` 层级中，tab 要么属于某个
 * Workspace（业务 tab），要么属于 App 节点（设置 / 全局面板）—— 后者不依附任何
 * Workspace，是联合类型的合法分支而非字符串哨兵。
 */
export type TabScope = { kind: 'workspace'; session: WorkspaceSession } | { kind: 'app' };

export interface Tab {
  id: string;
  /** 唯一身份字段：tab 携带完整领域地址；store 键由它推导（构造律，见 editorStore.addTab）。 */
  scope: TabScope;
  title: string;
  data: TabData;
}

/**
 * 某个 tab 空间的 `Tab` 注册表（id → Tab 查询的容器）。
 *
 * **不持有「前台 / 顺序」**：两者都是 `editorLayout[tabKey]` 的职责（组的 `tabIds` 即顺序，
 * `groups[activeGroupId].activeTabId` 即前台）—— 唯一派生点在
 * `src/shared/store/editorTabSelectors.ts`。曾有的 `activeTabId` 字段是分屏前的第二份表示，
 * 分屏 / 拖拽重排后与布局分叉（拖文件落错 pane、Cmd+W 关错 tab），已删除。
 */
export interface ProjectTabs {
  tabs: Tab[];
}

/** Minimal shape any tab-like item must satisfy for the generic TabItem. */
export interface TabLike {
  id: string;
  title: string;
}
