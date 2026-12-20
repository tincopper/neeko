import type { DebugAttemptDto } from '../../debug/operationContracts';

import { notifyOperationInfo, reportOperationFailure } from './operationFailure';
import { patchSessionRecord } from './shared';
import type { DebugStore, PendingDebugOperation } from './types';

type Get = () => DebugStore;
type SetPatch = (patch: Partial<DebugStore>) => void;

function completeRunningSession(
  get: Get,
  set: SetPatch,
  attempt: DebugAttemptDto,
  pending: PendingDebugOperation,
  shouldSurface: boolean,
): void {
  const sessionId = attempt.sessionId;
  if (!sessionId) return;
  const record = get().sessionsById[sessionId];
  if (!record) return;
  const status = record.info.status === 'starting' ? 'running' : record.info.status;
  if (status !== record.info.status) {
    set(patchSessionRecord(get(), sessionId, { info: { ...record.info, status } }));
  }
  get().completeLaunch(pending.projectId, sessionId);
  if (shouldSurface) {
    get().pushSessionConsole(
      sessionId,
      'sys',
      `Started: ${record.info.configName || pending.label} (${status})`,
    );
  }
  if (status === 'stopped' || status === 'starting') {
    void get().refreshStackAndVars(sessionId);
  }
}

function failurePayload(
  attempt: DebugAttemptDto,
  pending: PendingDebugOperation,
): { message: string; detail?: { stdout?: string; stderr?: string } } {
  const error = attempt.error;
  const code = error?.code ?? 'unknown';
  const raw = error?.message ?? 'Debug operation failed';
  const tails = {
    stdout: error?.stdoutTail ?? '',
    stderr: error?.stderrTail ?? '',
  };
  const hasTails = !!(tails.stdout || tails.stderr);
  if (code === 'build_failed' || code === 'build_spawn_failed' || code === 'build_plan_failed') {
    return {
      message:
        pending.kind === 'native-main'
          ? 'Main build failed; debug not started (see the build log in the DebugPanel console)'
          : 'Build failed; debug not started (see the build log in the DebugPanel console)',
      detail: tails,
    };
  }
  if (code === 'binary_not_found') {
    return {
      message:
        pending.kind === 'native-main'
          ? 'Main binary not found: the build produced no executable, debug not started'
          : 'No unique test binary: the build produced no test artifact, debug not started',
      detail: tails,
    };
  }
  if (code === 'binary_ambiguous') {
    return {
      message:
        pending.kind === 'native-main'
          ? 'Multiple main binaries found; cannot pick a debug target, debug not started'
          : 'Multiple test binaries found; cannot pick a debug target, debug not started',
      detail: tails,
    };
  }
  if (code === 'java_backend_unavailable') {
    const staticallyDetectable = !!(
      error?.remediation &&
      typeof error.remediation === 'object' &&
      (error.remediation as { staticallyDetectable?: boolean }).staticallyDetectable
    );
    const hint = staticallyDetectable
      ? ' Install the java-debug bundle from Settings → LSP, then retry.'
      : ' Retry once the Java language server finishes importing the project.';
    return { message: `${raw}${hint}` };
  }
  return { message: raw, ...(hasTails ? { detail: tails } : {}) };
}

function handleFailure(get: Get, attempt: DebugAttemptDto, pending: PendingDebugOperation): void {
  if (attempt.error?.code === 'java_backend_warming') {
    const msg = `JDTLS backend is warming up: ${attempt.error.message}. Click Debug again to retry.`;
    notifyOperationInfo(msg);
    get().pushConsoleFor(pending.projectId, 'sys', msg);
    return;
  }
  const failure = failurePayload(attempt, pending);
  reportOperationFailure(get, pending.projectId, failure.message, failure.detail);
}

/** Apply UI-only effects after a revision-accepted attempt snapshot. */
export function runAttemptEffects(
  get: Get,
  set: SetPatch,
  attempt: DebugAttemptDto,
  pending: PendingDebugOperation | null,
  source: 'event' | 'hydrate' | 'response',
): void {
  if (!pending || (pending.attemptId && pending.attemptId !== attempt.attemptId)) return;
  const shouldSurface = source !== 'hydrate';
  switch (attempt.state) {
    case 'starting':
      if (pending.buildStarted) {
        get().endBuild(pending.projectId);
        get().updatePendingOperation(attempt.requestId, { buildStarted: false });
      }
      if (shouldSurface && !pending.startLogged) {
        get().pushConsoleFor(pending.projectId, 'sys', `Starting: ${pending.label}…`);
        get().updatePendingOperation(attempt.requestId, { startLogged: true });
      }
      break;
    case 'running':
    case 'stopped':
      if (pending.buildStarted) get().endBuild(pending.projectId);
      get().setLaunchingFor(pending.projectId, false);
      completeRunningSession(get, set, attempt, pending, shouldSurface);
      get().clearPendingOperation(attempt.requestId);
      break;
    case 'failed':
      if (pending.buildStarted) get().endBuild(pending.projectId);
      get().failLaunch(pending.projectId);
      get().setLaunchingFor(pending.projectId, false);
      get().clearPendingOperation(attempt.requestId);
      if (shouldSurface) handleFailure(get, attempt, pending);
      break;
    case 'cancelled':
    case 'terminated':
      if (pending.buildStarted) get().endBuild(pending.projectId);
      get().failLaunch(pending.projectId);
      get().setLaunchingFor(pending.projectId, false);
      get().clearPendingOperation(attempt.requestId);
      break;
    default:
      break;
  }
}
