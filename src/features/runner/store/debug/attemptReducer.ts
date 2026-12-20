import type { DebugAttemptDto } from '../../debug/operationContracts';

import type { DebugStore } from './types';

export interface AttemptProjectionResult {
  accepted: boolean;
  applyEffects: boolean;
  patch: Partial<DebugStore>;
  order: number;
}

type Get = () => DebugStore;

/** Pure attempt reducer; rejects stale revisions before producing any patch. */
export function reduceAttemptSnapshot(get: Get, attempt: DebugAttemptDto): AttemptProjectionResult {
  const state = get();
  const currentAttemptId = state.latestAttemptByRequest[attempt.requestId];
  const currentAttempt = currentAttemptId ? state.attemptsById[currentAttemptId] : undefined;
  const currentOrder = state.attemptOrderByRequest[attempt.requestId] ?? 0;
  const pending = state.pendingOperationsByRequest[attempt.requestId];
  const pendingAttemptId = pending?.attemptId ?? state.pendingAttemptByRequest[attempt.requestId];
  if (currentAttempt && attempt.revision < currentAttempt.revision) {
    return { accepted: false, applyEffects: false, patch: {}, order: currentOrder };
  }
  const order = currentOrder + 1;
  const latestAttemptChanged = currentAttemptId !== attempt.attemptId;
  return {
    accepted: true,
    applyEffects:
      (!pending ||
        (pending.retrying
          ? attempt.cause === 'retry' &&
            (!pendingAttemptId || pendingAttemptId === attempt.attemptId)
          : !pendingAttemptId || pendingAttemptId === attempt.attemptId)) &&
      (latestAttemptChanged || !currentAttempt || attempt.state !== currentAttempt.state),
    order,
    patch: {
      attemptsById: { ...state.attemptsById, [attempt.attemptId]: attempt },
      latestAttemptByRequest: {
        ...state.latestAttemptByRequest,
        [attempt.requestId]: attempt.attemptId,
      },
      pendingAttemptByRequest: {
        ...state.pendingAttemptByRequest,
        ...(pending?.retrying || (pendingAttemptId && pendingAttemptId !== attempt.attemptId)
          ? {}
          : { [attempt.requestId]: attempt.attemptId }),
      },
      attemptOrderByRequest: {
        ...state.attemptOrderByRequest,
        [attempt.requestId]: order,
      },
    },
  };
}
