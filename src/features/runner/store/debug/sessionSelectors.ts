import type { ProjectId } from '@/shared/utils/workspaceRef';

import type { DapSessionInfo } from '../../types';

import type { DebugSessionRecord, DebugStore } from './types';

export function isLiveDebugSession(
  info: Pick<DapSessionInfo, 'sessionId' | 'status'> | null | undefined,
): boolean {
  return !!info?.sessionId && info.status !== 'terminated' && info.status !== 'ended';
}

export function sessionsForProject(
  state: Pick<DebugStore, 'sessionsById'>,
  projectId: ProjectId | null,
): DebugSessionRecord[] {
  if (!projectId) return [];
  return Object.values(state.sessionsById)
    .filter((record) => record.info.projectId === projectId)
    .sort(
      (a, b) => a.createdSeq - b.createdSeq || a.info.sessionId.localeCompare(b.info.sessionId),
    );
}

export function selectedSessionIdForProject(
  state: Pick<DebugStore, 'sessionsById' | 'selectedSessionIdByProject'>,
  projectId: ProjectId | null,
): string | null {
  if (!projectId) return null;
  const selected = state.selectedSessionIdByProject[projectId];
  if (selected && state.sessionsById[selected]?.info.projectId === projectId) return selected;
  return sessionsForProject(state, projectId).at(-1)?.info.sessionId ?? null;
}

export function selectedSessionForProject(
  state: Pick<DebugStore, 'sessionsById' | 'selectedSessionIdByProject'>,
  projectId: ProjectId | null,
): DebugSessionRecord | null {
  const id = selectedSessionIdForProject(state, projectId);
  return id ? (state.sessionsById[id] ?? null) : null;
}

export function selectedSessionInfoForProject(
  state: Pick<DebugStore, 'sessionsById' | 'selectedSessionIdByProject'>,
  projectId: ProjectId | null,
): DapSessionInfo | null {
  return selectedSessionForProject(state, projectId)?.info ?? null;
}
