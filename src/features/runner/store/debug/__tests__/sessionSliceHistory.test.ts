// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useWorkspaceStore } from '@/shared/store/workspaceStore';

import type * as DebugApi from '../../../api/debugApi';
import type { DebugRequest } from '../../../debug/operationContracts';
import type { DapSessionInfo, LaunchConfig } from '../../../types';
import { useDebugStore } from '../../debugStore';
import { createSessionRecord } from '../sessionRecord';
import { LIVE_SESSION_WAIT_TIMEOUT_MS } from '../sessionSelectors';

const debugStart = vi.hoisted(() => vi.fn());
const debugRetry = vi.hoisted(() => vi.fn());
const debugListAttempts = vi.hoisted(() => vi.fn());
const dapStopSession = vi.hoisted(() => vi.fn());
const dapControl = vi.hoisted(() => vi.fn());
const dapStackTrace = vi.hoisted(() => vi.fn());

vi.mock('../../../api/debugApi', async (importOriginal) => ({
  ...(await importOriginal<typeof DebugApi>()),
  debugStart,
  debugRetry,
  debugListAttempts,
  dapStopSession,
  dapControl,
  dapStackTrace,
}));

const CFG: LaunchConfig = {
  name: 'cfg',
  type: 'lldb',
  request: 'launch',
  program: '/proj/main.go',
  cwd: '${workspaceFolder}',
  args: [],
  mode: null,
  preLaunchTask: null,
  stopOnEntry: false,
};

let attemptSeq = 0;

beforeEach(() => {
  vi.clearAllMocks();
  attemptSeq = 0;
  useWorkspaceStore.setState({ byProject: {} });
  debugStart.mockImplementation(async (request: DebugRequest) => {
    attemptSeq += 1;
    return {
      attemptId: `a${attemptSeq}`,
      requestId: request.requestId,
      projectId: request.projectId,
      seq: attemptSeq,
      revision: attemptSeq,
    };
  });
  debugRetry.mockImplementation(async (requestId: string) => {
    attemptSeq += 1;
    return {
      attemptId: `a${attemptSeq}`,
      requestId,
      projectId: 'p1',
      seq: attemptSeq,
      revision: attemptSeq,
    };
  });
  debugListAttempts.mockResolvedValue([]);
  dapStopSession.mockResolvedValue(undefined);
  dapControl.mockResolvedValue(undefined);
  dapStackTrace.mockResolvedValue([]);
  useDebugStore.setState({
    sessionsById: {},
    selectedSessionIdByProject: {},
    launchingProjects: {},
    buildProgressByProject: {},
    attemptsById: {},
    pendingAttemptByRequest: {},
    pendingOperationsByRequest: {},
    configs: [CFG],
    selectedConfigName: 'cfg',
    projectDiagnostics: {},
    pendingLaunchLinesByProject: {},
    earlyTerminalSessionIds: {},
    panelOpen: false,
  });
});

const state = () => useDebugStore.getState();

function simulateRunning(request: DebugRequest, sessionId: string): void {
  const attemptId = state().pendingOperationsByRequest[request.requestId]?.attemptId ?? 'a1';
  state().applyAttemptEvent({
    attemptId,
    requestId: request.requestId,
    projectId: request.projectId,
    seq: 1,
    revision: 1,
    cause: 'initial',
    state: 'running',
    artifact: null,
    sessionId,
    error: null,
  });
}

describe('session history dedupe and deletion', () => {
  const named = (sessionId: string, configName: string, status: string): DapSessionInfo => ({
    sessionId,
    projectId: 'p1',
    projectPath: '/proj',
    configName,
    status,
  });

  it('prunes previous terminal history with the same configName when a new session starts', () => {
    state().registerSession(named('old-1', 'Debug test: pkg.TestA', 'terminated'));
    state().registerSession(named('other', 'Debug test: pkg.TestB', 'ended'), false);

    state().registerSession(named('new', 'Debug test: pkg.TestA', 'running'));

    expect(Object.keys(state().sessionsById).sort()).toEqual(['new', 'other']);
    expect(state().selectedSessionIdByProject.p1).toBe('new');
  });

  it('prunes same-name terminal history when registering over an event-created placeholder', () => {
    state().registerSession(named('old-1', 'Debug test: pkg.TestA', 'terminated'));
    useDebugStore.setState((s) => ({
      sessionsById: {
        ...s.sessionsById,
        new: createSessionRecord({
          sessionId: 'new',
          projectId: 'p1',
          projectPath: '',
          configName: '',
          status: 'starting',
        }),
      },
    }));

    state().registerSession(named('new', 'Debug test: pkg.TestA', 'running'));

    expect(Object.keys(state().sessionsById)).toEqual(['new']);
  });

  it('keeps only the latest same-name record when live siblings end one after another', async () => {
    state().registerSession(named('live-1', 'Debug test: pkg.TestA', 'running'));
    state().registerSession(named('live-2', 'Debug test: pkg.TestA', 'running'));

    await state().stop('live-1');
    expect(Object.keys(state().sessionsById).sort()).toEqual(['live-1', 'live-2']);

    await state().stop('live-2');
    expect(Object.keys(state().sessionsById)).toEqual(['live-2']);
  });

  it('does not prune sessions with an empty configName (placeholder sessions)', () => {
    state().registerSession(named('old-1', '', 'terminated'));
    state().registerSession(named('new', '', 'running'));

    expect(Object.keys(state().sessionsById).sort()).toEqual(['new', 'old-1']);
  });

  it('waits for the live same-configName session to end before launching again', async () => {
    await state().start('p1');
    simulateRunning(debugStart.mock.calls[0][0], 's1');
    expect(Object.keys(state().sessionsById)).toEqual(['s1']);

    const pending = state().startWithConfig('p1', CFG);
    await Promise.resolve();
    await Promise.resolve();
    // 前一个同名会话仍在运行：不启动、不覆盖，排队等待。
    expect(debugStart).toHaveBeenCalledTimes(1);
    expect(Object.keys(state().sessionsById)).toEqual(['s1']);

    await state().stop('s1');
    const result = await pending;
    expect(result?.attemptId).toBe('a2');
    expect(debugStart).toHaveBeenCalledTimes(2);
    simulateRunning(debugStart.mock.calls[1][0], 's2');
    // s1 已终态且与新会话同名：注册时被剪掉，列表只剩最新一条。
    expect(Object.keys(state().sessionsById)).toEqual(['s2']);
  });

  it('waits for the live submissionKey session to end, then launches and prunes the old record', async () => {
    state().registerSession(
      named('live-1', 'Debug test: pkg.TestA', 'running'),
      true,
      null,
      'beginFlow',
      'target-key',
    );
    const pending = state().startWithConfig(
      'p1',
      { ...CFG, name: 'Debug test: pkg.TestA' },
      { submissionKey: 'target-key' },
    );
    await Promise.resolve();
    await Promise.resolve();
    expect(debugStart).not.toHaveBeenCalled();
    expect(Object.keys(state().sessionsById)).toEqual(['live-1']);

    await state().stop('live-1');
    const next = await pending;
    expect(next?.attemptId).toBe('a1');
    expect(debugStart).toHaveBeenCalledTimes(1);
    simulateRunning(debugStart.mock.calls[0][0], 's3');
    expect(Object.keys(state().sessionsById)).toEqual(['s3']);
  });

  it('stopSilent leaves only the latest same-name record', async () => {
    state().registerSession(named('live-1', 'Debug test: pkg.TestA', 'running'));
    state().registerSession(named('live-2', 'Debug test: pkg.TestA', 'running'));

    await state().stopSilent('p1');

    expect(Object.keys(state().sessionsById)).toEqual(['live-2']);
  });

  it('keeps live sessions with the same configName (does not prune running siblings)', () => {
    state().registerSession(named('live-1', 'cfg', 'running'));
    state().registerSession(named('live-2', 'cfg', 'running'));
    expect(Object.keys(state().sessionsById).sort()).toEqual(['live-1', 'live-2']);
  });

  it('startWithConfig surfaces a wait timeout as console error instead of hanging', async () => {
    vi.useFakeTimers();
    try {
      state().registerSession(named('live-1', 'cfg', 'running'));
      const pending = state().startWithConfig('p1', CFG);
      await vi.advanceTimersByTimeAsync(LIVE_SESSION_WAIT_TIMEOUT_MS);

      expect(await pending).toBeNull();
      expect(state().projectDiagnostics.p1?.some((line) => line.kind === 'err')).toBe(true);
      expect(Object.keys(state().sessionsById)).toEqual(['live-1']);
      expect(debugStart).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('deleteSession removes terminal history and falls back selection to the latest remaining', () => {
    state().registerSession(named('live', 'Debug test: pkg.TestA', 'running'), false);
    state().registerSession(named('hist', 'Debug test: pkg.TestA', 'terminated'), false);
    state().selectSession('hist');

    state().deleteSession('hist');

    expect(state().sessionsById.hist).toBeUndefined();
    expect(state().sessionsById.live).toBeDefined();
    expect(state().selectedSessionIdByProject.p1).toBeNull();
  });

  it('resets stale terminal record when a live session reuses the same id', () => {
    state().registerSession(named('dap-1', 'cfg', 'terminated'));
    state().pushSessionConsole('dap-1', 'err', 'old crash output');

    state().registerSession(named('dap-1', 'cfg', 'running'));

    const record = state().sessionsById['dap-1'];
    expect(record.info.status).toBe('running');
    expect(record.consoleLines).toEqual([]);
  });

  it('deleteSession ignores live sessions and unknown ids', () => {
    state().registerSession(named('live', 'cfg', 'running'));
    state().deleteSession('live');
    state().deleteSession('missing');
    expect(state().sessionsById.live).toBeDefined();
  });
});
