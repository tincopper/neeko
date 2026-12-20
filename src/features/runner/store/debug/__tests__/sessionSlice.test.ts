// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useProjectStore } from '@/shared/store/projectStore';
import { useWorkspaceStore } from '@/shared/store/workspaceStore';

import type * as DebugApi from '../../../api/debugApi';
import type { DebugRequest } from '../../../debug/operationContracts';
import type { DapSessionInfo, LaunchConfig } from '../../../types';
import { useDebugStore } from '../../debugStore';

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

function sessionFor(sessionId: string, projectId = 'p1', status = 'running'): DapSessionInfo {
  return { sessionId, projectId, projectPath: '/proj', configName: sessionId, status };
}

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
const sessionRecord = (id = 's1') => state().sessionsById[id];

function lastRequest(): DebugRequest {
  return debugStart.mock.calls.at(-1)?.[0] as DebugRequest;
}

function simulateRunning(request: DebugRequest, sessionId = 's1'): void {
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

describe('sessionSlice config operation launch', () => {
  it('submits a config request and records the launch intent on the session', async () => {
    await state().start('p1');
    const request = lastRequest();
    expect(request.target).toMatchObject({ kind: 'config', config: CFG });
    expect(request.label).toBe('cfg');

    simulateRunning(request);
    expect(sessionRecord().lastLaunch).toEqual({ projectId: 'p1', label: 'cfg', kind: 'config' });
    expect(sessionRecord().requestId).toBe(request.requestId);
    expect(sessionRecord().attemptId).toBe('a1');

    await state().rerun('p1', 's1');
    expect(debugRetry).toHaveBeenCalledWith(request.requestId);
  });

  it('does not overwrite the previous session intent when a new launch fails', async () => {
    await state().start('p1');
    simulateRunning(lastRequest());
    const previous = sessionRecord().lastLaunch;
    await state().stop('s1');
    debugStart.mockRejectedValueOnce(new Error('boom'));
    await expect(state().start('p1')).rejects.toThrow();
    expect(sessionRecord().lastLaunch).toBe(previous);
  });

  it('retries startWithConfig launches through debug_retry', async () => {
    const accepted = await state().startWithConfig('p1', CFG);
    expect(accepted?.attemptId).toBe('a1');
    const request = lastRequest();
    simulateRunning(request);

    await state().rerun('p1', 's1');

    expect(sessionRecord().lastLaunch).toEqual({ projectId: 'p1', label: 'cfg', kind: 'config' });
    expect(debugRetry).toHaveBeenCalledWith(request.requestId);
  });

  it('keeps each session launch intent when another session is stopped', async () => {
    await state().start('p1');
    simulateRunning(lastRequest(), 's1');
    await state().startWithConfig('p1', { ...CFG, name: 'cfg2' });
    simulateRunning(lastRequest(), 's2');
    const s1Intent = sessionRecord('s1').lastLaunch;
    const s2Intent = sessionRecord('s2').lastLaunch;

    await state().stop('s1');

    expect(sessionRecord('s1').lastLaunch).toBe(s1Intent);
    expect(sessionRecord('s2').lastLaunch).toBe(s2Intent);
  });
});

describe('sessionSlice multi-session launch and rerun', () => {
  it('keeps multiple sessions live and selects the newest launch', async () => {
    await state().start('p1');
    simulateRunning(lastRequest(), 's1');
    await state().startWithConfig('p1', { ...CFG, name: 'cfg2' });
    simulateRunning(lastRequest(), 's2');

    expect(Object.keys(state().sessionsById)).toEqual(['s1', 's2']);
    expect(state().sessionsById.s1.info.status).toBe('running');
    expect(state().selectedSessionIdByProject.p1).toBe('s2');
  });

  it('reruns only the explicitly targeted session', async () => {
    await state().start('p1');
    simulateRunning(lastRequest(), 's1');
    state().setLastLaunch({ projectId: 'p1', label: 'target', kind: 'config' }, 's1');

    await state().rerun('p1', 's1');
    expect(debugRetry).toHaveBeenCalledTimes(1);
  });

  it('does nothing when no session has a rerun intent', async () => {
    await state().rerun('p1');
    expect(debugRetry).not.toHaveBeenCalled();
  });

  it('does not launch twice while the project launch guard is active', async () => {
    state().setLaunchingFor('p1', true);
    await state().start('p1');
    await state().startWithConfig('p1', CFG);
    expect(debugStart).not.toHaveBeenCalled();
  });

  it('captures the execution root before async config loading', async () => {
    useWorkspaceStore.getState().setActiveWorkspace('p1', null);
    useDebugStore.setState({
      configs: [],
      selectedConfigName: '',
      loadConfigs: (async () => {
        useWorkspaceStore.getState().setActiveWorkspace('p1', '/repo/.worktrees/other');
        useDebugStore.setState({ configs: [CFG], selectedConfigName: 'cfg' });
      }) as never,
    });
    await state().start('p1');
    expect(lastRequest().worktreePath).toBeNull();
  });

  it('stops the requested session without affecting its sibling', async () => {
    state().registerSession(sessionFor('s1'));
    state().registerSession(sessionFor('s2'), false);
    await state().stop('s1');
    expect(dapStopSession).toHaveBeenCalledWith('s1');
    expect(sessionRecord('s1').info.status).toBe('terminated');
    expect(sessionRecord('s2').info.status).toBe('running');
  });

  it('stops only inactive project live sessions and preserves history', async () => {
    state().registerSession(sessionFor('s1', 'p1'));
    state().registerSession(sessionFor('s2', 'p1'), false);
    state().registerSession(sessionFor('s3', 'p2'), false);
    await state().stopSilent('p1');
    expect(dapStopSession.mock.calls.map(([id]) => id).sort()).toEqual(['s1', 's2']);
    expect(sessionRecord('s1').info.status).toBe('terminated');
    expect(sessionRecord('s2').info.status).toBe('terminated');
    expect(sessionRecord('s3').info.status).toBe('running');
  });
});

/**
 * 无参动作的目标解析（title bar 的 Stop/Continue、面板清错误）—— 唯一实现
 * `activeTargetId`：缺参时目标 = **当前激活项目**的选中 session。
 */
describe('无参动作的目标解析（activeTargetId）', () => {
  beforeEach(() => {
    useProjectStore.setState({ activeProject: { id: 'p1' } as never });
    useDebugStore.setState({ sessionsById: {}, selectedSessionIdByProject: {} });
  });

  it('stop() 停掉当前激活项目的选中 session', async () => {
    state().registerSession(sessionFor('s1', 'p1'));
    await state().stop();
    expect(dapStopSession).toHaveBeenCalledWith('s1');
    expect(sessionRecord('s1').info.status).toBe('terminated');
  });

  it('control() 作用于当前激活项目的选中 session', async () => {
    state().registerSession(sessionFor('s1', 'p1'));
    await state().control('continue');
    expect(dapControl).toHaveBeenCalledWith('s1', 'continue');
  });

  it('当前项目没有选择时，control() 不得发往其他项目的会话', async () => {
    state().registerSession(sessionFor('s2', 'p2'));
    await state().control('continue');
    expect(dapControl).not.toHaveBeenCalled();
  });

  it('clearError() 清掉选中 session 的错误（无参不再 no-op）', () => {
    state().registerSession(sessionFor('s1', 'p1', 'stopped'));
    useDebugStore.setState({
      sessionsById: {
        ...useDebugStore.getState().sessionsById,
        s1: { ...sessionRecord('s1'), error: 'boom' },
      },
    });
    state().clearError();
    expect(sessionRecord('s1').error).toBeNull();
  });
});
