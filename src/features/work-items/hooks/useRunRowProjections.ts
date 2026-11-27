import { useMemo } from 'react';
import { useShallow } from 'zustand/shallow';

import { useEditorStore } from '@/shared/store/editorStore';
import type { Tab } from '@/shared/types/tab';
import type { WorkspaceSession } from '@/shared/utils/workspaceRef';

import type { WorkItemRun } from '../types';
import { openRunTabIds } from '../utils/runStatus';

import { useSingleRunSessions, type SingleRunSessions } from './useSingleRunSessions';

/** 渲染一行执行记录所需的、来自**别的域**的两份投影。 */
export interface RunRowProjections {
  /** 活跃 Workspace 里**还开着**的、记录指向的 tab id（决定 Open 是否可点）。 */
  openTabIds: Set<string>;
  /** single 记录的执行域状态（含「是否已 hydrate」）。 */
  sessions: SingleRunSessions;
}

/**
 * 执行记录 → 行所需投影的**唯一**读取点。
 *
 * 三件事住在一起，因为它们回答同一个问题（「这些记录指向的东西现在还在不在、是什么状态」），
 * 而宿主 `WorkItemRunsSection` 的职责是编排动作与列表，不是逐个域取数。
 *
 * # 为什么要扫全部 tab 空间，却又不订全部
 *
 * 记录是**历史**：它指向的 tab 可能属于另一个 Workspace（换项目 / 换 worktree 之后），只查
 * 当前空间会得到「tab 已关闭」的错结论，所以筛选必须跨空间。
 *
 * 但 `Tab.title` 会被 agent 的 OSC 标题频繁改写 —— 直接订阅整个 `state.tabs` 会让任意
 * Workspace 的任意标题变动都重渲染执行区。`useShallow` 把结果窄成「runs 指向的那几个 tab」：
 * 只有当这些 tab 自己的引用变了才重渲染。
 */
export function useRunRowProjections(
  runs: readonly WorkItemRun[],
  activeSession: WorkspaceSession | null,
): RunRowProjections {
  const runTabIds = useMemo(() => new Set(runs.map((record) => record.ref.id)), [runs]);
  const runTabs = useEditorStore(
    useShallow((state) =>
      Object.values(state.tabs)
        .flatMap((space) => space.tabs)
        .filter((tab: Tab) => runTabIds.has(tab.id)),
    ),
  );

  const openTabIds = useMemo(() => openRunTabIds(runTabs, activeSession), [runTabs, activeSession]);
  const sessions = useSingleRunSessions(runs, runTabs);

  return useMemo(() => ({ openTabIds, sessions }), [openTabIds, sessions]);
}
