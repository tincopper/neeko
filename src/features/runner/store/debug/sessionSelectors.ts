import type { ProjectId } from '@/shared/utils/workspaceRef';

import type { DapSessionInfo } from '../../types';

import type { DebugSessionRecord, DebugStore } from './types';

/** 项目是否有在途的调试启动链（构建中或 DAP 启动中）。 */
export function isProjectLaunchBusy(
  state: Pick<DebugStore, 'launchingProjects' | 'buildProgressByProject'>,
  projectId: ProjectId | null,
): boolean {
  return (
    !!projectId &&
    (!!state.launchingProjects?.[projectId] || !!state.buildProgressByProject?.[projectId])
  );
}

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

/** 同项目同 configName 是否已有 live 会话（重复提交 DAP 启动的校验）。 */
export function hasLiveSessionForConfig(
  state: Pick<DebugStore, 'sessionsById'>,
  projectId: ProjectId | null,
  configName: string,
): boolean {
  if (!projectId || !configName || !state.sessionsById) return false;
  return Object.values(state.sessionsById).some(
    (record) =>
      record.info.projectId === projectId &&
      record.info.configName === configName &&
      isLiveDebugSession(record.info),
  );
}

/** 同项目同提交目标（`submissionKey`）是否已有 live 会话。 */
export function hasLiveSubmission(
  state: Pick<DebugStore, 'sessionsById'>,
  projectId: ProjectId | null,
  submissionKey: string | null | undefined,
): boolean {
  if (!projectId || !submissionKey || !state.sessionsById) return false;
  return Object.values(state.sessionsById).some(
    (record) =>
      record.info.projectId === projectId &&
      record.submissionKey === submissionKey &&
      isLiveDebugSession(record.info),
  );
}
