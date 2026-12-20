// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type * as DebugApi from '../../../api/debugApi';
import type { DapSessionInfo } from '../../../types';
import { useDebugStore } from '../../debugStore';
import { waitForNoLiveSubmission } from '../sessionSelectors';

const debugListAttempts = vi.hoisted(() => vi.fn());
const dapStopSession = vi.hoisted(() => vi.fn());

vi.mock('../../../api/debugApi', async (importOriginal) => ({
  ...(await importOriginal<typeof DebugApi>()),
  debugListAttempts,
  dapStopSession,
}));

const state = () => useDebugStore.getState();

function sessionFor(sessionId: string, status = 'running'): DapSessionInfo {
  return { sessionId, projectId: 'p1', projectPath: '/proj', configName: sessionId, status };
}

beforeEach(() => {
  vi.clearAllMocks();
  debugListAttempts.mockResolvedValue([]);
  dapStopSession.mockResolvedValue(undefined);
  useDebugStore.setState({
    sessionsById: {},
    selectedSessionIdByProject: {},
    attemptsById: {},
    latestAttemptByRequest: {},
    attemptOrderByRequest: {},
    pendingAttemptByRequest: {},
    pendingOperationsByRequest: {},
    launchingProjects: {},
    buildProgressByProject: {},
    projectDiagnostics: {},
    pendingLaunchLinesByProject: {},
    earlyTerminalSessionIds: {},
  });
});

describe('attempt revision ordering', () => {
  it('rejects stale snapshots before changing attempt indexes', () => {
    state().registerPendingOperation({
      requestId: 'r1',
      attemptId: 'a2',
      projectId: 'p1',
      label: 'Debug test',
      originSource: 'x.go',
      submissionKey: 's',
      kind: 'native-test',
      startLogged: false,
      buildStarted: true,
    });
    const current = {
      attemptId: 'a2',
      requestId: 'r1',
      projectId: 'p1',
      seq: 2,
      revision: 5,
      cause: 'retry' as const,
      state: 'starting' as const,
      artifact: null,
      sessionId: null,
      error: null,
    };
    state().applyAttemptEvent(current, 'event');
    state().applyAttemptEvent(
      {
        ...current,
        attemptId: 'a1',
        revision: 4,
        seq: 1,
        state: 'cancelled',
      },
      'event',
    );

    expect(state().latestAttemptByRequest.r1).toBe('a2');
    expect(state().pendingAttemptByRequest.r1).toBe('a2');
    expect(state().attemptsById.a1).toBeUndefined();
  });
});

describe('retry attempt admission ordering', () => {
  it('ignores superseded cancellation and accepts the retried attempt before ack', () => {
    state().registerPendingOperation({
      requestId: 'r1',
      attemptId: null,
      projectId: 'p1',
      label: 'Debug test',
      originSource: 'x.go',
      submissionKey: 's',
      kind: 'native-test',
      startLogged: false,
      buildStarted: true,
      retrying: true,
    });
    state().bindAcceptedAttempt('r1', 'a1');
    const old = {
      attemptId: 'a1',
      requestId: 'r1',
      projectId: 'p1',
      seq: 1,
      revision: 3,
      cause: 'initial' as const,
      state: 'cancelled' as const,
      artifact: null,
      sessionId: null,
      error: null,
    };
    state().applyAttemptEvent(old, 'event');
    expect(state().pendingOperationsByRequest.r1).toBeDefined();
    expect(state().latestAttemptByRequest.r1).toBe('a1');

    const retry = {
      ...old,
      attemptId: 'a2',
      seq: 2,
      revision: 4,
      cause: 'retry' as const,
      state: 'requested' as const,
    };
    state().applyAttemptEvent(retry, 'event');
    expect(state().latestAttemptByRequest.r1).toBe('a2');
    expect(state().pendingOperationsByRequest.r1).toBeDefined();
  });
});

describe('hydrateAttempts', () => {
  it('binds backend attempts onto existing session records', async () => {
    state().registerSession(sessionFor('s1'));
    const record = state().sessionsById.s1;
    useDebugStore.setState({
      sessionsById: {
        ...state().sessionsById,
        s1: { ...record, info: { ...record.info, configName: 'Debug test: pkg.TestA' } },
      },
    });
    debugListAttempts.mockResolvedValueOnce([
      {
        attemptId: 'a9',
        requestId: 'r9',
        projectId: 'p1',
        seq: 1,
        revision: 1,
        operationKind: 'config',
        label: 'Debug test: pkg.TestA',
        originSource: 'src/A.java',
        submissionKey: 'p1|config|A',
        cause: 'initial',
        state: 'running',
        artifact: null,
        sessionId: 's1',
        error: null,
      },
    ]);

    await state().hydrateAttempts('p1');

    expect(state().attemptsById.a9.state).toBe('running');
    expect(state().sessionsById.s1.requestId).toBe('r9');
    expect(state().sessionsById.s1.attemptId).toBe('a9');
    expect(state().sessionsById.s1.lastLaunch).toEqual({
      projectId: 'p1',
      label: 'Debug test: pkg.TestA',
      kind: 'config',
    });
  });
});

describe('waitForNoLiveSubmission', () => {
  it('resolves immediately when nothing is live', async () => {
    await expect(
      waitForNoLiveSubmission(useDebugStore, 'p1', { configName: 'cfg' }),
    ).resolves.toBeUndefined();
  });

  it('unblocks when the live session reaches a terminal status', async () => {
    state().registerSession(sessionFor('live-1'));
    const pending = waitForNoLiveSubmission(useDebugStore, 'p1', {
      configName: 'live-1',
      timeoutMs: false,
    });

    await state().stop('live-1');
    await expect(pending).resolves.toBeUndefined();
  });

  it('rejects on timeout instead of hanging forever on a stuck session', async () => {
    state().registerSession(sessionFor('stuck'));
    await expect(
      waitForNoLiveSubmission(useDebugStore, 'p1', { configName: 'stuck', timeoutMs: 20 }),
    ).rejects.toThrow('Timed out waiting');
  });

  it('rejects with AbortError when the signal aborts', async () => {
    state().registerSession(sessionFor('live-1'));
    const controller = new AbortController();
    const pending = waitForNoLiveSubmission(useDebugStore, 'p1', {
      configName: 'live-1',
      timeoutMs: false,
      signal: controller.signal,
    });
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
  });
});
