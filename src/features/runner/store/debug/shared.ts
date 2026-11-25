import { useNotificationStore } from '@/shared/store/notificationStore';
import type { ProjectId } from '@/shared/utils/workspaceRef';

import type { StopLocationState } from '../../stopLocation';
import type { BreakpointEntry, DapSessionInfo } from '../../types';

import type { DebugSessionRecord, DebugStore } from './types';

export const EMPTY_BP_ENTRIES: readonly BreakpointEntry[] = Object.freeze([]);
export const CLEAR_EXPANSION = {
  childrenByRef: {},
  expandedRefs: {},
  loadingRefs: {},
  varErrors: {},
} as const;

export function isBreakpointEffective(enabled: boolean, muted: boolean): boolean {
  return enabled && !muted;
}

export function toVisualEntries(
  entries: readonly BreakpointEntry[],
  muted: boolean,
): { line: number; enabled: boolean }[] {
  return entries.map((entry) => ({
    line: entry.line,
    enabled: isBreakpointEffective(entry.enabled, muted),
  }));
}

export function breakpointSyncKey(
  absFilePath: string,
  visual: readonly { line: number; enabled: boolean }[],
): string {
  return `${absFilePath}:${visual.map((entry) => `${entry.line}:${entry.enabled ? 1 : 0}`).join(',')}`;
}

export function notifyError(message: string) {
  useNotificationStore.getState().addNotification({ type: 'error', title: 'Debug', message });
}

export function logDebugStackError(msg: string) {
  console.warn('[debug]', msg);
}

let consoleSeq = 0;
export function nextConsoleSeq(): string {
  return `c-${++consoleSeq}`;
}

export function isLiveSession(session: DapSessionInfo | null | undefined): boolean {
  return !!session?.sessionId && session.status !== 'terminated' && session.status !== 'ended';
}

export function patchSessionRecord(
  state: DebugStore,
  sessionId: string,
  patch: Partial<DebugSessionRecord>,
): Partial<DebugStore> {
  const record = state.sessionsById[sessionId];
  if (!record) return {};
  return {
    sessionsById: {
      ...state.sessionsById,
      [sessionId]: { ...record, ...patch },
    },
  };
}

export function endedSessionRecord(
  record: DebugSessionRecord,
  locationState: StopLocationState,
  statusMessage = 'Session terminated',
): DebugSessionRecord {
  return {
    ...record,
    info: {
      ...record.info,
      status: 'terminated',
      statusMessage: record.info.statusMessage ?? statusMessage,
    },
    locationSeq: locationState.locationSeq + 1,
    generation: null,
    ...CLEAR_EXPANSION,
  };
}

export function sessionFailurePatch(projectId: ProjectId, message: string): Partial<DebugStore> {
  return {
    projectErrors: { [projectId]: message },
    panelOpen: true,
    panelTab: 'console',
  };
}
