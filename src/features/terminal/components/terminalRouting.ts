import { useEditorStore } from '@/shared/store/editorStore';
import { selectActiveTabId, selectOrderedTabs } from '@/shared/store/editorTabSelectors';
import type { Tab } from '@/shared/types';
import type { WorkspaceSession } from '@/shared/utils/workspaceRef';

import { pasteIntoAgent } from '../utils/agentAutoLaunch';

import { resolveTerminalEntryOfTab } from './terminalCache';
import { pasteToTerminalSession } from './terminalCommands';

/**
 * terminal / agent 插入路由 —— **全仓唯一的前台仲裁点**（决议 Q2）。
 *
 * 与 `terminalCache.resolveTerminalEntry`（低层精确 resolve）分工：
 * 本模块只回答「该往 session 内哪个 tab 插」，低层只回答「该 tab 的 PTY 在哪」。
 *
 * **顺序口径只实现一次**：本模块不自带任何 `sort` —— 它消费 `editorTabSelectors.selectOrderedTabs`
 * （顺序 = `editorLayout` 的 `tabIds`，左组 → 右组 → pinned）。其余「要某一类 tab」的需求
 * 一律是**在这个有序序列上 filter**（filter 保序），不是第二套顺序实现。
 * 10-12 实测同一问题全仓曾有 7 个答案（order 升序 / order 降序 / 数组顺序 /
 * Map 插入顺序），「插入落哪个 tab」与「刷新落哪个 PTY」口径不一致就是当时的成因。
 *
 * `tabs[session.key]` 是 editor store 的 workspace 空间键（与 `session.key` 同源），
 * 因此跨 session 串写在构造上不可表达。
 *
 * **本模块不再编排 agent 目标**：`insertToSessionAgent`（composer 优先 → Agent CLI 降级）
 * 已迁到 `@/features/agent-chat/api/insertToSessionAgent`，使依赖方向为
 * agent-chat → terminal（高层编排依赖低层仲裁），terminal 不再反向依赖 agent-chat。
 * 本模块对外只提供：有序序列上的前台仲裁（`foregroundTerminalTab` /
 * `foregroundAgentCliTab` / `foregroundAgentChatTabs`）与「把文本写进某个精确目标」
 * （`insertToTerminalTarget` / `insertToSessionTerminal`）。
 */

export interface ForegroundTarget {
  tab: Tab;
  /** true = 该 tab 不是当前激活 tab（调用方据此提示实际落点）。 */
  isFallback: boolean;
}

/** 本 session 的 tab 空间快照：**一次** store 读取同时给出有序序列与激活 tab。 */
interface SessionTabSpace {
  /** 纯视觉顺序（布局 left → right → pinned）；「前台优先」只在 `pickFirst` 内判定。 */
  ordered: Tab[];
  activeTabId: string | null;
}

/**
 * 本 session 的 tab 空间视图 —— **唯一**顺序/前台口径，全部由布局派生
 * （`editorTabSelectors`：顺序 = `tabIds`，前台 = 激活组的 `activeTabId`）。
 *
 * 其余「要某一类 tab」的需求一律是在 `ordered` 上 filter（filter 保序）——
 * 那是一层**类型**筛选，不是第二层**顺序**口径（决议 Q2）。
 * 历史病根：同一份顺序曾有 `Tab.order`（创建序）与布局 `tabIds`（视觉序）两个真源，
 * 重排后仲裁读旧序 —— 已删除该字段，顺序只此一处派生。
 */
function sessionTabSpace(session: WorkspaceSession): SessionTabSpace {
  const state = useEditorStore.getState();
  const ordered = selectOrderedTabs(state, session.key);
  const activeTabId = selectActiveTabId(state, session.key);
  return { ordered, activeTabId };
}

/** 前台判定只此一处：`isFallback` 不是调用方各自算的。 */
function foregroundTargetOf(space: SessionTabSpace, tab: Tab): ForegroundTarget {
  return { tab, isFallback: tab.id !== space.activeTabId };
}

/**
 * 在有序序列上取首个命中者：**当前激活 tab 优先**，否则纯视觉序首个。
 *
 * 等价于此前的「把激活 tab 置顶后 find」，但不改写 `space.ordered` ——
 * 候选枚举需要的是**纯视觉序**（tab 栏顺序），两者不能混用一份数组。
 */
function pickFirst(
  space: SessionTabSpace,
  predicate: (tab: Tab) => boolean,
): ForegroundTarget | null {
  const active = space.ordered.find((t) => t.id === space.activeTabId);
  const picked = active && predicate(active) ? active : space.ordered.find(predicate);
  return picked ? foregroundTargetOf(space, picked) : null;
}

/** agent 目标的谓词只此一处（前台仲裁与候选枚举共用）。 */
const isAgentCliTab = (tab: Tab): boolean =>
  tab.data.kind === 'terminal' && tab.data.agentId !== null;

const isAgentChatTab = (tab: Tab): boolean => tab.data.kind === 'agent-chat';

/**
 * 本 session tab 空间的**一次快照、三类视图**。
 *
 * 派发目标枚举（`editor/selection-ai/dispatchTarget`）同时需要「全部 tab 的视觉序」
 * 与「两类候选」—— 此前三次读 store、两次排序，且各自复制谓词。这里一次读出、
 * 一次排序、谓词复用，其余入口全部从本函数派生。
 */
export interface SessionTabCategories {
  /** 全部 tab（**纯视觉序**，不置顶）。 */
  ordered: ForegroundTarget[];
  /** Agent CLI 终端（同序 filter）。 */
  agentCli: ForegroundTarget[];
  /** agent-chat tab（同序 filter）。 */
  agentChat: ForegroundTarget[];
}

export function categorizeSessionTabs(session: WorkspaceSession): SessionTabCategories {
  const space = sessionTabSpace(session);
  const ordered = space.ordered.map((tab) => foregroundTargetOf(space, tab));
  return {
    ordered,
    agentCli: ordered.filter(({ tab }) => isAgentCliTab(tab)),
    agentChat: ordered.filter(({ tab }) => isAgentChatTab(tab)),
  };
}

/**
 * 该 session 内的**终端**插入目标：前台终端；无前台终端 → 同 session 首个终端（视觉序，
 * 布局 `tabIds`）；无终端 → null。**禁止跨 session**（tabs 键即 session.key）。
 */
export function foregroundTerminalTab(session: WorkspaceSession): ForegroundTarget | null {
  return pickFirst(sessionTabSpace(session), (t) => t.data.kind === 'terminal');
}

/**
 * 该 session 内的 **Agent CLI 终端** tab（terminal kind + `agentId`）——
 * 在同一个有序序列上过滤，**不另起 sort**（决议 Q2）。
 *
 * 取代此前两处自带口径的实现：`pickerUtils.findAgentCliTab`（order **降序**，
 * 「最近新增优先」）与 `useEditorAgentActions.findAgentTab`（数组顺序，不排序）。
 */
export function foregroundAgentCliTab(session: WorkspaceSession): ForegroundTarget | null {
  return pickFirst(sessionTabSpace(session), isAgentCliTab);
}

/**
 * 该 session 内的**全部 Agent CLI 终端**（terminal kind + `agentId !== null`）——
 * 纯视觉序（tab 栏顺序），**不自带 sort**（决议 Q2），返回全量候选而非首个。
 *
 * 与 `foregroundAgentCliTab` 的分工：那个回答「消息该落到哪一个」（激活优先），
 * 本函数回答「有哪些可选」（视觉序，供下拉列表）。两者共用同一谓词与同一快照派生，
 * 不存在两套「谁是 agent 终端」的口径。
 */
export function agentCliTabs(session: WorkspaceSession): ForegroundTarget[] {
  return categorizeSessionTabs(session).agentCli;
}

/**
 * 该 session 内的 **agent-chat composer** 候选（Q1 决议的首选目标）——
 * 同样只在同一个有序序列上过滤。
 *
 * 返回**全量候选**而非首个：`PaneContent` 只渲染每组的激活 tab ⇒
 * 「tab 存在于 store」≠「它的 composer 已挂载」，而「未挂载的 composer」在
 * registry 里不存在（投递返回 false）。编排层（`insertToSessionAgent`，已迁至 agent-chat）
 * 沿序逐个试，由 registry 回答「有没有人在」—— 它本来就是这个问题唯一的答案源。
 * **不**在此探测「已挂载集合」：那会把同一事实抄第二份，必然与 registry 漂移。
 */
export function foregroundAgentChatTabs(session: WorkspaceSession): ForegroundTarget[] {
  return categorizeSessionTabs(session).agentChat;
}

export interface InsertToSessionTerminalResult {
  ok: boolean;
  /** 命中时的实际落点标题（调用方 toast 用）。 */
  landedTabTitle?: string;
  /** true = 落点不是当前激活 tab。 */
  isFallback?: boolean;
}

export interface InsertToTerminalTargetOptions {
  /**
   * true = 把文本作为**已提交消息**写入：bracketed 正文一笔 → 150ms → 回车单独一笔
   * （`pasteIntoAgent` 的既有协议）。
   *
   * 不能一次写 `text + '\r'`：正文里的换行会让 TUI 在第一个换行处提前提交，多行
   * 问题只剩第一行；也不能只把 `\r` 塞进 bracketed 包裹 —— 包裹内的回车只是粘贴正文。
   */
  submit?: boolean;
}

/**
 * 把文本写进**指定的**终端目标（精确 tabId → resolve PTY → 写入）。
 *
 * 「该选哪个 tab」是调用方的事（`foregroundTerminalTab` / `foregroundAgentCliTab`）；
 * 本函数只回答「把这个目标写进去，成不成」。agent 目标编排（已迁至 agent-chat）
 * 的 Agent CLI 降级分支即消费它。
 *
 * 默认是 bracketed-paste（只进缓冲、不执行）；`{ submit: true }` 才是「发送并提交」。
 */
export function insertToTerminalTarget(
  session: WorkspaceSession,
  target: ForegroundTarget,
  text: string,
  opts: InsertToTerminalTargetOptions = {},
): InsertToSessionTerminalResult {
  // **pane 无关** resolve：本函数只知道前台 tab，不知道它被拆成几个 pane。
  // 旧实现走 `terminalCache.resolveTerminalEntry` 的两参形态（`paneId` 默认 `'p1'`）——
  // 终端不在第一个 pane（右侧 dock / 分屏）时精确键恒 miss，返回 `{ ok: false }`
  // 且无任何提示：这就是 2026-11 「拖文件到终端什么都没发生」的原始事故。
  const entry = resolveTerminalEntryOfTab(session, target.tab.id);
  if (!entry?.sessionId) return { ok: false };

  if (opts.submit) {
    // 正文与提交分两笔，间隔复用 agent 首条消息的同一常量（150ms）。
    void pasteIntoAgent(entry.sessionId, text);
  } else {
    pasteToTerminalSession(entry.sessionId, text);
  }
  return {
    ok: true,
    landedTabTitle: target.tab.title,
    isFallback: target.isFallback,
  };
}

/**
 * 唯一编排（终端）：route（前台仲裁）→ resolve（精确 PTY）→ paste。
 *
 * 无终端 / PTY 未就绪 → `{ ok: false }`（显式失败，调用方 toast/降级）。
 */
export function insertToSessionTerminal(
  session: WorkspaceSession,
  text: string,
): InsertToSessionTerminalResult {
  const target = foregroundTerminalTab(session);
  if (!target) return { ok: false };
  return insertToTerminalTarget(session, target, text);
}
