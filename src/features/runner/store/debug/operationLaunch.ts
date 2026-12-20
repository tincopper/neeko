import { debugJavaStart, debugListAttempts, debugRetry, debugStart } from '../../api/debugApi';
import type {
  AcceptedAttempt,
  DebugRequest,
  JavaDebugStartResponse,
} from '../../debug/operationContracts';

import { reportOperationFailure } from './operationFailure';
import {
  hasLiveSessionForConfig,
  hasLiveSubmission,
  isProjectLaunchBusy,
  waitForNoLiveSubmission,
  type NoLiveSubmissionWaitStore,
} from './sessionSelectors';
import type {
  DebugOperationKind,
  DebugStore,
  PendingDebugOperation,
  StartOperationOptions,
} from './types';

type Get = () => DebugStore;

interface PendingSeed {
  requestId: string;
  projectId: DebugRequest['projectId'];
  label: string;
  originSource: string | null;
  submissionKey: string;
  kind: DebugOperationKind;
}

export function operationKindOf(request: DebugRequest): DebugOperationKind {
  if (request.target.kind === 'native') {
    return request.target.targetKind === 'test' ? 'native-test' : 'native-main';
  }
  if (request.target.kind === 'config') return 'config';
  return 'jdtls';
}

export async function startJavaOperation(
  get: Get,
  api: NoLiveSubmissionWaitStore,
  request: DebugRequest,
  opts: StartOperationOptions = {},
): Promise<JavaDebugStartResponse | null> {
  const { projectId } = request;
  if (isProjectLaunchBusy(get(), projectId)) return null;
  const submissionKey = opts.submissionKey ?? request.submissionKey;
  if (!(await waitForLiveSubmission(get, api, projectId, request.label, submissionKey)))
    return null;
  if (isProjectLaunchBusy(get(), projectId)) return null;
  const seed: PendingSeed = {
    requestId: request.requestId,
    projectId,
    label: request.label,
    originSource: opts.originSource ?? (request.originSource || null),
    submissionKey,
    kind: 'jdtls',
  };
  prepareUi(get, seed, undefined, opts.reset !== false);
  try {
    get().updatePendingOperation(request.requestId, { retrying: false });
    const response = await debugJavaStart(request);
    get().bindAcceptedAttempt(request.requestId, response.attempt.attemptId);
    get().setPendingOperationAttempt(request.requestId, response.attempt.attemptId);
    get().applyAttemptEvent(response.attempt, 'response');
    return response;
  } catch (error) {
    cleanupAdmission(get, projectId, request.requestId);
    throw error;
  }
}

export function buildLabelFor(kind: DebugOperationKind): string | undefined {
  if (kind === 'native-test') return 'Building test binary…';
  if (kind === 'native-main') return 'Building main binary…';
  return undefined;
}

function registerPending(get: Get, seed: PendingSeed, buildLabel?: string): void {
  const pending: PendingDebugOperation = {
    requestId: seed.requestId,
    attemptId: null,
    projectId: seed.projectId,
    label: seed.label,
    originSource: seed.originSource,
    submissionKey: seed.submissionKey,
    kind: seed.kind,
    startLogged: false,
    buildStarted: !!buildLabel,
    retrying: false,
  };
  get().registerPendingOperation(pending);
}

function prepareUi(
  get: Get,
  seed: PendingSeed,
  buildLabel: string | undefined,
  reset: boolean,
): void {
  const { projectId } = seed;
  if (reset) get().beginLaunch(projectId);
  get().beginFlow(projectId, 'console');
  get().setLaunchingFor(projectId, true);
  if (buildLabel) {
    get().beginBuild(projectId, buildLabel);
    get().pushConsoleFor(projectId, 'sys', buildLabel);
  }
  registerPending(get, seed, buildLabel);
}

function cleanupAdmission(get: Get, projectId: PendingSeed['projectId'], requestId: string): void {
  get().clearPendingOperation(requestId);
  get().endBuild(projectId);
  get().failLaunch(projectId);
  get().setLaunchingFor(projectId, false);
}

async function waitForLiveSubmission(
  get: Get,
  api: NoLiveSubmissionWaitStore,
  projectId: PendingSeed['projectId'],
  label: string,
  submissionKey: string,
): Promise<boolean> {
  const state = api.getState();
  if (
    !hasLiveSessionForConfig(state, projectId, label) &&
    !hasLiveSubmission(state, projectId, submissionKey)
  ) {
    return true;
  }
  try {
    await waitForNoLiveSubmission(api, projectId, { submissionKey, configName: label });
    return true;
  } catch (error) {
    reportOperationFailure(get, projectId, String(error));
    return false;
  }
}

/** Replay backend attempt snapshots for a fresh/late window. */
export async function hydrateDebugAttempts(
  get: Get,
  _setPatch: (patch: Partial<DebugStore>) => void,
  projectId: DebugRequest['projectId'],
): Promise<void> {
  try {
    const attempts = await debugListAttempts(projectId);
    for (const attempt of attempts) {
      get().applyAttemptEvent(attempt, 'hydrate');
    }
  } catch (error) {
    get().pushLaunchConsole(projectId, 'err', `Failed to hydrate debug attempts: ${String(error)}`);
  }
}

/** Admit one backend debug operation and return its accepted attempt. */
export async function startDebugOperation(
  get: Get,
  api: NoLiveSubmissionWaitStore,
  request: DebugRequest,
  opts: StartOperationOptions = {},
): Promise<AcceptedAttempt | null> {
  const { projectId } = request;
  if (isProjectLaunchBusy(get(), projectId)) return null;
  const submissionKey = opts.submissionKey ?? request.submissionKey;
  if (!(await waitForLiveSubmission(get, api, projectId, request.label, submissionKey)))
    return null;
  if (isProjectLaunchBusy(get(), projectId)) return null;
  const seed: PendingSeed = {
    requestId: request.requestId,
    projectId,
    label: request.label,
    originSource: opts.originSource ?? (request.originSource || null),
    submissionKey,
    kind: operationKindOf(request),
  };
  prepareUi(get, seed, opts.buildLabel, opts.reset !== false);
  try {
    const ack = await debugStart(request);
    get().bindAcceptedAttempt(request.requestId, ack.attemptId);
    get().setPendingOperationAttempt(request.requestId, ack.attemptId);
    const latest = get().latestAttemptByRequest[request.requestId];
    const snapshot = latest ? get().attemptsById[latest] : undefined;
    if (snapshot?.attemptId === ack.attemptId) get().applyAttemptEvent(snapshot, 'response');
    return ack;
  } catch (error) {
    cleanupAdmission(get, projectId, request.requestId);
    throw error;
  }
}

/** Retry the operation bound to an existing session. */
export async function retryDebugOperation(
  get: Get,
  api: NoLiveSubmissionWaitStore,
  projectId: DebugRequest['projectId'],
  sessionId: string,
): Promise<AcceptedAttempt | null> {
  const record = get().sessionsById[sessionId];
  const requestId = record?.requestId;
  const intent = record?.lastLaunch;
  if (!record || !requestId || !intent || intent.projectId !== projectId) return null;
  if (isProjectLaunchBusy(get(), projectId)) return null;
  if (record.info.status !== 'terminated' && record.info.status !== 'ended') {
    await get().stop(sessionId);
  }
  const submissionKey = record.submissionKey ?? `${projectId}|${intent.kind}|${intent.label}`;
  if (!(await waitForLiveSubmission(get, api, projectId, intent.label, submissionKey))) return null;
  if (isProjectLaunchBusy(get(), projectId)) return null;
  const seed: PendingSeed = {
    requestId,
    projectId,
    label: intent.label,
    originSource: record.originSource,
    submissionKey,
    kind: intent.kind,
  };
  prepareUi(get, seed, buildLabelFor(intent.kind), true);
  get().updatePendingOperation(requestId, { retrying: true });
  try {
    const ack = await debugRetry(requestId);
    get().bindAcceptedAttempt(requestId, ack.attemptId);
    get().setPendingOperationAttempt(requestId, ack.attemptId);
    const latest = get().latestAttemptByRequest[requestId];
    const snapshot = latest ? get().attemptsById[latest] : undefined;
    if (snapshot?.attemptId === ack.attemptId) get().applyAttemptEvent(snapshot, 'response');
    return ack;
  } catch (error) {
    cleanupAdmission(get, projectId, requestId);
    throw error;
  }
}
