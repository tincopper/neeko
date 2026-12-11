import React from 'react';

import type { SessionView } from '@/shared/types/liveSessions';

import type { TeamRunRefreshResult, TeamRunTarget, WorkItemRun } from '../types';
import {
  runDisplayState,
  transcriptAvailabilityOf,
  type TranscriptTarget,
} from '../utils/runStatus';

import WorkItemRunRow from './WorkItemRunRow';

/**
 * 执行记录的**列表**：加载态 / 空态 / 每一行的投影。
 *
 * # 为什么单独一个组件
 *
 * 「每一行该显示什么」需要三份来自别的域的投影（会话状态、tab 是否还在、团队地址），
 * 而宿主 `WorkItemRunsSection` 的职责是编排动作（发起执行 / 刷新 / 跳转）。把逐行投影
 * 留在宿主里，宿主就同时拥有「动作编排」与「三域取数」两种改变理由。
 *
 * # 每行都走同一套判据，不在这里分支
 *
 * | 投影 | 唯一实现 |
 * | --- | --- |
 * | 状态 | `runDisplayState`（single 走执行域、team/flow 走快照） |
 * | 原始会话地址 | `transcriptTargetOf`（三段都来自会话自己） |
 *
 * 列表只负责把它们喂给行组件 —— 任何一条判据都不在这里重写。
 */
interface WorkItemRunListProps {
  runs: readonly WorkItemRun[];
  loading: boolean;
  /** single 记录的执行域状态（含 `null` = 已 hydrate 且查不到）。 */
  byRunId: Map<string, SessionView | null>;
  /** live-sessions 快照是否已到（`false` ⇒ 状态不可判，不宣称「已消失」）。 */
  hydrated: boolean;
  /** 活跃 Workspace 里还开着的、记录指向的 tab。 */
  openTabIds: Set<string>;
  /** team 记录的刷新结果（快照 + 团队地址）。 */
  teamTargets: Record<string, TeamRunRefreshResult | undefined>;
  now: number;
  onRefresh: () => void;
  onOpen: (tabId: string) => void;
  onOpenTeam?: (target: TeamRunTarget) => void;
  onOpenTranscript?: (target: TranscriptTarget) => void;
}

const WorkItemRunList: React.FC<WorkItemRunListProps> = React.memo(
  ({
    runs,
    loading,
    byRunId,
    hydrated,
    openTabIds,
    teamTargets,
    now,
    onRefresh,
    onOpen,
    onOpenTeam,
    onOpenTranscript,
  }) => {
    if (loading) {
      return (
        <p role="status" className="mt-1.5 text-micro text-text-muted">
          Loading runs…
        </p>
      );
    }
    if (runs.length === 0) {
      return <p className="mt-1.5 text-micro text-text-muted">No runs yet</p>;
    }
    return (
      <ul aria-label="Runs" className="mt-2 flex flex-col gap-1 rounded-md bg-bg-tertiary p-1">
        {runs.map((record) => {
          const session = byRunId.get(record.id) ?? null;
          return (
            <WorkItemRunRow
              key={record.id}
              run={record}
              state={runDisplayState(record, session, hydrated)}
              transcript={transcriptAvailabilityOf(record, session, hydrated)}
              tabOpen={record.ref.kind === 'session' && openTabIds.has(record.ref.id)}
              teamTarget={teamTargets[record.id]?.target ?? null}
              now={now}
              refreshing={loading}
              onRefresh={onRefresh}
              onOpen={onOpen}
              onOpenTeam={onOpenTeam}
              onOpenTranscript={onOpenTranscript}
            />
          );
        })}
      </ul>
    );
  },
);
WorkItemRunList.displayName = 'WorkItemRunList';

export default WorkItemRunList;
