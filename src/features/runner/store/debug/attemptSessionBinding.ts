import type { DebugAttemptDto } from '../../debug/operationContracts';

import { createSessionRecord } from './sessionRecord';
import { patchSessionRecord, withSessionRecord } from './shared';
import type { DebugStore, PendingDebugOperation } from './types';

type Get = () => DebugStore;
type SetPatch = (patch: Partial<DebugStore>) => void;

/** Bind a backend attempt snapshot to the session already owned by DAP events. */
export function bindAttemptSession(
  get: Get,
  set: SetPatch,
  attempt: DebugAttemptDto,
  pending: PendingDebugOperation | null,
  selectSession: boolean,
): void {
  const sessionId = attempt.sessionId;
  if (!sessionId) return;
  const existing = get().sessionsById[sessionId];
  const projectId = pending?.projectId ?? attempt.projectId;
  const intent =
    attempt.label && attempt.operationKind
      ? { projectId, label: attempt.label, kind: attempt.operationKind }
      : pending
        ? { projectId, label: pending.label, kind: pending.kind }
        : null;

  if (!existing) {
    const earlyTerminal = !!get().earlyTerminalSessionIds[sessionId];
    const base = createSessionRecord({
      sessionId,
      projectId,
      projectPath: '',
      configName: attempt.label ?? pending?.label ?? '',
      // Attempt state is operation state. DAP session events remain the source
      // of session liveness, so a newly bound record starts as a placeholder.
      status: earlyTerminal
        ? 'terminated'
        : attempt.state === 'stopped'
          ? 'stopped'
          : attempt.state === 'terminated'
            ? 'terminated'
            : attempt.state === 'failed' || attempt.state === 'cancelled'
              ? 'ended'
              : attempt.state === 'running'
                ? 'running'
                : 'starting',
    });
    const record = {
      ...base,
      requestId: attempt.requestId,
      attemptId: attempt.attemptId,
      originSource: attempt.originSource ?? pending?.originSource ?? null,
      submissionKey: attempt.submissionKey ?? pending?.submissionKey ?? null,
      lastLaunch: intent,
    };
    const earlyTerminalSessionIds = { ...get().earlyTerminalSessionIds };
    if (earlyTerminal) delete earlyTerminalSessionIds[sessionId];
    set({
      ...withSessionRecord(get(), record),
      earlyTerminalSessionIds,
      selectedSessionIdByProject: {
        ...get().selectedSessionIdByProject,
        ...(selectSession ? { [projectId]: sessionId } : {}),
      },
    });
    if (earlyTerminal) get().pushSessionConsole(sessionId, 'sys', 'Session terminated');
    return;
  }

  set(
    patchSessionRecord(get(), sessionId, {
      info: {
        ...existing.info,
        projectId: existing.info.projectId || projectId,
        configName: existing.info.configName || attempt.label || pending?.label || '',
      },
      requestId: attempt.requestId,
      attemptId: attempt.attemptId,
      originSource: attempt.originSource ?? pending?.originSource ?? existing.originSource,
      submissionKey: attempt.submissionKey ?? pending?.submissionKey ?? existing.submissionKey,
      lastLaunch: existing.lastLaunch ?? intent,
    }),
  );
  if (selectSession) {
    set({
      selectedSessionIdByProject: {
        ...get().selectedSessionIdByProject,
        [projectId]: sessionId,
      },
    });
  }
}
