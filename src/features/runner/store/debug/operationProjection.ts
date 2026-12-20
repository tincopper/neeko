import type { DebugAttemptDto } from '../../debug/operationContracts';

import { runAttemptEffects } from './attemptEffects';
import { reduceAttemptSnapshot } from './attemptReducer';
import { bindAttemptSession } from './attemptSessionBinding';
import type { DebugStore } from './types';

type Get = () => DebugStore;
type SetPatch = (patch: Partial<DebugStore>) => void;

/** Apply one authoritative snapshot: reducer → session binding → UI effects. */
export function applyAttemptProjection(
  get: Get,
  set: SetPatch,
  attempt: DebugAttemptDto,
  source: 'event' | 'hydrate' | 'response' = 'event',
): void {
  const result = reduceAttemptSnapshot(get, attempt);
  if (!result.accepted) return;
  set(result.patch);
  const pending = get().pendingOperationsByRequest[attempt.requestId] ?? null;
  bindAttemptSession(get, set, attempt, pending, source !== 'hydrate');
  if (result.applyEffects || (source === 'response' && pending?.attemptId === attempt.attemptId))
    runAttemptEffects(get, set, attempt, pending, source);
}
