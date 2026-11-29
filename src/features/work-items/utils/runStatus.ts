import { tabSession } from '@/shared/selectors/liveSessionSelectors';
import type { SessionState, SessionView } from '@/shared/types/liveSessions';
import type { Tab } from '@/shared/types/tab';
import { tabWorkspaceSession } from '@/shared/utils/tabIdentity';
import type { WorkspaceSession } from '@/shared/utils/workspaceRef';

import type { RunState, WorkItemRun } from '../types';

/**
 * 一行执行记录可以展示的状态词汇。
 *
 * 它是 `RunState`（hub 存的快照词表）与 `SessionState`（执行域 live-sessions 词表）的**并集**，
 * 因为不同档的权威源本来就不同：`single` 回执行域查，`team` / `flow` 读快照。
 *
 * 定义在这里而不是内联在组件里：并集是**域决策**（哪两套词表会被同时渲染），`WorkItemRunRow`
 * 只应该拿到一个已经判定好的值。词表被 `RUN_STATE_*` 三张 `Record` 全量消费，任一域新增状态
 * 都会在那些表上编译失败 —— 那是我们要的提示，不是要绕过的东西。
 */
export type RunDisplayState = RunState | SessionState;

/**
 * 一条 single 记录的原始 transcript 地址。
 *
 * 三段缺一不可：`agentId` + `nativeSessionId` 拼 conversation 域的复合键（铸造点是
 * `conversationIdOf`），`workspaceKey` 决定 tab 落在哪个单元 —— 三者都来自**会话自己**
 * （执行域的事实），不从「当前激活项目」推。
 */
export interface TranscriptTarget {
  agentId: string;
  nativeSessionId: string;
  /** `WorkspaceSession.key()`（后端铸造；消费侧只用 `fromKey` 反解，不自己拼）。 */
  workspaceKey: string;
}

/**
 * 从 single Run 指向的 terminal tab 求出 live-sessions 权威条目。
 *
 * `ref.id` 是导航用的 tab id；agent 状态身份是 tab.data.ptySessionId。身份判定**复用**共享
 * selector [`tabSession`]（`kind + sessionId`），不在消费侧追加条件 —— 同一事实两套判据会让
 * 侧栏与本面板对「这条 tab 有没有会话」给出相反答案。
 */
export function liveSessionForSingleRun(
  run: WorkItemRun,
  tabs: readonly Tab[],
  sessions: readonly SessionView[],
): SessionView | null {
  if (run.mode !== 'single' || run.ref.kind !== 'session') return null;

  const tab = tabs.find((candidate) => candidate.id === run.ref.id);
  if (tab?.data.kind !== 'terminal') return null;

  return tabSession(tab, sessions);
}

/**
 * 这条 single 记录的**原生会话地址**（`agentId` + CLI 自己的会话 id）。
 *
 * `null` 有三种来源，处理方式**相同**（置灰 + 说明），但含义不同：
 *
 * | 来源 | 含义 |
 * | --- | --- |
 * | 不是 single / 没有会话 | 这档没有 transcript 可看（team 的历史在任务板上） |
 * | 会话没上报 `nativeSessionId` | CLI 没装 hook / 还没上报 —— 「还不知道」，不是「没有」 |
 * | 会话没有 agent | 纯 shell 终端：CLI 不产生会话文件 |
 *
 * 复合键的铸造归 `conversationIdOf`（conversation 域的唯一入口），本函数只交出两段身份，
 * 让调用方自己拼 `agentId:nativeId` 会把格式变成第二个契约（红线 12 同一条纪律）。
 */
export function transcriptTargetOf(
  run: WorkItemRun,
  session: SessionView | null,
): TranscriptTarget | null {
  if (run.mode !== 'single' || session === null) return null;
  const { agentId, nativeSessionId, workspaceKey } = session;
  if (agentId === null || nativeSessionId === null) return null;
  // 单元地址取自**会话自己**的 `workspaceKey`（后端铸造的唯一 key）：记录是历史，用户可能
  // 已经切到别的项目 / 工作树，用激活单元落键会把 tab 登记到另一棵树下面。
  return { agentId, nativeSessionId, workspaceKey };
}

/**
 * WorkItemRunsSection 的 single 状态投影：集中循环，组件只负责接线。
 */
export function liveSessionsForRuns(
  runs: readonly WorkItemRun[],
  tabs: readonly Tab[],
  sessions: readonly SessionView[],
): Map<string, SessionView | null> {
  const result = new Map<string, SessionView | null>();
  for (const run of runs) {
    if (run.mode === 'single') result.set(run.id, liveSessionForSingleRun(run, tabs, sessions));
  }
  return result;
}

/**
 * 一条执行记录**该显示什么状态** —— 域权威的唯一仲裁点。
 *
 * # 三档的权威源
 *
 * | 档 | 权威 | 为什么 |
 * | --- | --- | --- |
 * | `single` | live-sessions（执行域） | 快照只是缓存；「做完了没有」必须回执行域查 |
 * | `team` / `flow` | `snapshot.state` | 没有等价的单条 live session，快照就是这档的事实 |
 *
 * # 为什么需要 `hydrated`
 *
 * live-sessions 快照在 app 启动期异步 hydrate，此前 `sessions` 是空数组。把「还没拉到」与
 * 「查过了、确实没有」压成同一档，会让面板在启动窗口里对所有 single 记录断言一个假事实
 * （「No longer available」）。所以未 hydrate 时返回 `null`：**不宣称**任何状态。
 *
 * 这是「要判断对方做了什么，只能问对方的读接口」的直接后果 —— `hydratedAt` 就是那个接口，
 * 不用「数组为空」去反推「没有会话」。
 */
export function runDisplayState(
  run: WorkItemRun,
  session: SessionView | null,
  hydrated: boolean,
): RunDisplayState | null {
  if (run.mode !== 'single') return run.snapshot.state;
  if (!hydrated) return null;
  // 域侧已不存在：`unknown` 是合法值，不伪装成 `failed`。
  return session?.state ?? 'unknown';
}

/**
 * 活跃 Workspace 里**还开着**的、被执行记录指向的 tab。
 *
 * 入参 `tabs` 是宿主已经按「runs 指向哪些 tab」筛过的那一份（见 `WorkItemRunsSection`），
 * 所以这里只做地址比较：`tabWorkspaceSession` 是 tab → Workspace 地址的唯一投影入口，
 * 不自己从 `scope` 里挖字段。
 *
 * 记录是历史、tab 可能早已被关掉或被换到另一个 Workspace：这两种情况都不该给一个「点了必定
 * 无声失败」的按钮，所以判定放在渲染期，结果如实变成 `disabled`。
 */
export function openRunTabIds(
  tabs: readonly Tab[],
  activeSession: WorkspaceSession | null,
): Set<string> {
  if (activeSession === null) return new Set();
  const result = new Set<string>();
  for (const tab of tabs) {
    if (tabWorkspaceSession(tab)?.key === activeSession.key) result.add(tab.id);
  }
  return result;
}
