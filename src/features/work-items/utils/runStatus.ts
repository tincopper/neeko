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
 * 「这条 single 记录能不能打开原始 transcript」——**一个**判定，六种结果。
 *
 * # 为什么不是 `TranscriptTarget | null`
 *
 * `null` 把五件**用户该做的事完全不同**的情况压成一句含糊的「不可用」：
 *
 * | 结果 | 用户看到 | 用户该做什么 |
 * | --- | --- | --- |
 * | `available` | 可点 | 点它 |
 * | `not-reported` | CLI 还没上报会话 id | 去设置里打开 agent CLI hooks |
 * | `gone` | 那条会话已经不在了 | 重跑一次，或去看终端 |
 * | `plain-shell` | 纯 shell 没有 transcript | 换成 agent 会话重跑 |
 * | `unknown` | 会话列表还没到 | 等一秒 |
 * | `unsupported` | 这一档的历史在别处 | 去团队板 / 终端 |
 *
 * 一句话糊住这五种，最贵的后果是 `not-reported` 被读成「这次执行什么都没留下」——
 * 而真相是「打开一个开关就能看」（hook 主开关默认关，见 `notification/types.rs`）。
 *
 * # `hydrated` 参与判定
 *
 * 未 hydrate 时 `session === null` 不代表「会话没了」（判据七第 2 条），所以先报
 * `unknown`，不宣称 `gone` —— 启动窗口里说「那条会话已经不在了」是假事实。
 */
export type TranscriptAvailability =
  | { kind: 'available'; target: TranscriptTarget }
  /** team / flow：历史在任务板或 flow run 上，不在这条记录里。 */
  | { kind: 'unsupported' }
  /** live-sessions 快照还没到：现在下任何结论都是猜。 */
  | { kind: 'unknown' }
  /** 会话已经不在注册表里（重启 / 关闭 / 进程没了）。 */
  | { kind: 'gone' }
  /** 纯 shell 终端：没有 agent，也就没有 CLI 会话文件。 */
  | { kind: 'plain-shell' }
  /** 会话在，但 CLI 还没上报原生 id（没装 hook / 这一版不上报）。 */
  | { kind: 'not-reported' };

/**
 * 判定一条记录的 transcript 可用性（**唯一**判定点，行组件只渲染）。
 *
 * 顺序即契约：先排除「这一档根本没有」与「还不知道」，再看会话是否还在，最后看这个会话
 * 有没有可寻址的原生 id。反过来判会在启动窗口里把 `unknown` 说成 `gone`。
 */
export function transcriptAvailabilityOf(
  run: WorkItemRun,
  session: SessionView | null,
  hydrated: boolean,
): TranscriptAvailability {
  if (run.mode !== 'single' || run.ref.kind !== 'session') return { kind: 'unsupported' };
  if (!hydrated) return { kind: 'unknown' };
  if (session === null) return { kind: 'gone' };
  if (session.agentId === null) return { kind: 'plain-shell' };
  if (session.nativeSessionId === null) return { kind: 'not-reported' };
  return {
    kind: 'available',
    // 单元地址取自**会话自己**的 `workspaceKey`（后端铸造的唯一 key）：记录是历史，用户可能
    // 已经切到别的项目 / 工作树，用激活单元落键会把 tab 登记到另一棵树下面。
    target: {
      agentId: session.agentId,
      nativeSessionId: session.nativeSessionId,
      workspaceKey: session.workspaceKey,
    },
  };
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
