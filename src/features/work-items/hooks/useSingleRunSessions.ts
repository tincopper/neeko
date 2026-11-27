import { useMemo } from 'react';

import { useLiveSessionsStore } from '@/shared/store/liveSessionsStore';
import type { SessionView } from '@/shared/types/liveSessions';
import type { Tab } from '@/shared/types/tab';

import type { WorkItemRun } from '../types';
import { liveSessionsForRuns } from '../utils/runStatus';

/** single Run 的执行域状态快照（含「是否已 hydrate」这一档）。 */
export interface SingleRunSessions {
  /** `run.id` → 权威条目；`null` = 已 hydrate 且查不到（「已不可查」，不是失败）。 */
  byRunId: Map<string, SessionView | null>;
  /** live-sessions 快照是否已到；`false` ⇒ 状态不可判定，不得宣称「已消失」。 */
  hydrated: boolean;
}

/**
 * 从 live-sessions 唯一快照派生 single Run 的 agent 会话状态。
 *
 * WorkItemRunsSection 只负责执行区编排；tab/session 身份匹配属于这个读取 hook，避免组件
 * 同时承担动作、列表、执行域状态投影三种变化理由。
 *
 * `hydrated` 与 `byRunId` 必须一起返回：只给 Map 的话，消费侧无法区分「快照还没到」与
 * 「查过了没有这条会话」，于是会把启动窗口误报成「已不可查」。两者都来自同一次订阅。
 */
export function useSingleRunSessions(
  runs: readonly WorkItemRun[],
  tabs: readonly Tab[],
): SingleRunSessions {
  const sessions = useLiveSessionsStore((state) => state.sessions);
  const hydrated = useLiveSessionsStore((state) => state.hydratedAt !== null);

  const byRunId = useMemo(() => liveSessionsForRuns(runs, tabs, sessions), [runs, sessions, tabs]);

  return useMemo(() => ({ byRunId, hydrated }), [byRunId, hydrated]);
}
