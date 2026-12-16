// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useProjectStore } from '@/shared/store/projectStore';
import { useWorkspaceStore } from '@/shared/store/workspaceStore';

import type * as DebugApi from '../../../api/debugApi';
import type { DapSessionInfo, LaunchConfig } from '../../../types';
import { useDebugStore } from '../../debugStore';

const dapCheckAdapter = vi.hoisted(() => vi.fn());
const dapStartSession = vi.hoisted(() => vi.fn());
const dapStartSessionConfig = vi.hoisted(() => vi.fn());
const dapStopSession = vi.hoisted(() => vi.fn());
const dapControl = vi.hoisted(() => vi.fn());
const dapStackTrace = vi.hoisted(() => vi.fn());

vi.mock('../../../api/debugApi', async (importOriginal) => ({
  ...(await importOriginal<typeof DebugApi>()),
  dapCheckAdapter,
  dapStartSession,
  dapStartSessionConfig,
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

beforeEach(() => {
  vi.clearAllMocks();
  useWorkspaceStore.setState({ byProject: {} });
  dapCheckAdapter.mockResolvedValue(true);
  dapStartSession.mockResolvedValue(sessionFor('s1'));
  dapStartSessionConfig.mockResolvedValue(sessionFor('s2'));
  dapStopSession.mockResolvedValue(undefined);
  dapControl.mockResolvedValue(undefined);
  dapStackTrace.mockResolvedValue([]);
  useDebugStore.setState({
    sessionsById: {},
    selectedSessionIdByProject: {},
    launchingProjects: {},
    buildProgressByProject: {},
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

describe('sessionSlice.lastLaunch', () => {
  it('records a launch intent on the new session', async () => {
    await state().start('p1');
    expect(sessionRecord().lastLaunch?.projectId).toBe('p1');
    expect(sessionRecord().lastLaunch?.label).toBe('cfg');
    await sessionRecord().lastLaunch!.replay();
    expect(dapStartSessionConfig).toHaveBeenCalledTimes(1);
  });

  it('does not overwrite the previous session intent when a new launch fails', async () => {
    await state().start('p1');
    const previous = sessionRecord().lastLaunch;
    await state().stop('s1');
    dapStartSession.mockRejectedValueOnce(new Error('boom'));
    await expect(state().start('p1')).rejects.toThrow();
    expect(sessionRecord().lastLaunch).toBe(previous);
  });

  it('keeps each session launch intent when another session is stopped', async () => {
    await state().start('p1');
    await state().startWithConfig(
      'p1',
      { ...CFG, name: 'cfg2' },
      {
        starter: async () => sessionFor('s2'),
      },
    );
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
    await state().startWithConfig(
      'p1',
      { ...CFG, name: 'cfg2' },
      {
        starter: async () => sessionFor('s2'),
      },
    );

    expect(Object.keys(state().sessionsById)).toEqual(['s1', 's2']);
    expect(state().sessionsById.s1.info.status).toBe('running');
    expect(state().selectedSessionIdByProject.p1).toBe('s2');
  });

  it('reruns only the explicitly targeted session intent', async () => {
    await state().start('p1');
    const replay = vi.fn(async () => {});
    state().setLastLaunch({ projectId: 'p1', label: 'target', replay }, 's1');

    await state().rerun('p1', 's1');
    expect(replay).toHaveBeenCalledTimes(1);
  });

  it('does nothing when no session has a rerun intent', async () => {
    await state().rerun('p1');
    expect(dapStartSessionConfig).not.toHaveBeenCalled();
  });

  it('does not launch twice while the project launch guard is active', async () => {
    state().setLaunchingFor('p1', true);
    await state().start('p1');
    await state().startWithConfig('p1', CFG);
    expect(dapStartSession).not.toHaveBeenCalled();
    expect(dapStartSessionConfig).not.toHaveBeenCalled();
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
    expect(dapStartSession).toHaveBeenCalledWith('p1', null, 'cfg', undefined);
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
 *
 * 三个动作此前各写一套回退，其中两套是错的：
 * - `stop()` 先由 sessionId 反查 projectId ⇒ 缺参时恒不动作（Stop 点了没反应）；
 * - `control()` 取 `selectedSessionIdByProject` 里任意项目的第一个值 ⇒ 跨项目泄漏。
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
    // 只有 p2 的会话（p2 有历史选择，但当前激活的是 p1）。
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

describe('session history dedupe and deletion', () => {
  const named = (sessionId: string, configName: string, status: string): DapSessionInfo => ({
    sessionId,
    projectId: 'p1',
    projectPath: '/proj',
    configName,
    status,
  });

  it('keeps previous terminal history when a new session starts (does not overwrite)', () => {
    state().registerSession(named('old-1', 'Debug test: pkg.TestA', 'terminated'));
    state().registerSession(named('other', 'Debug test: pkg.TestB', 'ended'), false);

    state().registerSession(named('new', 'Debug test: pkg.TestA', 'running'));

    expect(Object.keys(state().sessionsById).sort()).toEqual(['new', 'old-1', 'other']);
    expect(state().selectedSessionIdByProject.p1).toBe('new');
  });

  it('rejects a duplicate launch while the same configName session is live', async () => {
    dapStartSession.mockResolvedValueOnce({ ...sessionFor('s1'), configName: CFG.name });
    await state().start('p1');
    const before = sessionRecord('s1').consoleLines;
    const starter = vi.fn(async () => sessionFor('s2'));

    const result = await state().startWithConfig('p1', CFG, { starter });

    expect(result).toBeNull();
    expect(starter).not.toHaveBeenCalled();
    expect(Object.keys(state().sessionsById)).toEqual(['s1']);
    expect(sessionRecord('s1').consoleLines).toEqual(before);
  });

  it('rejects a duplicate submissionKey while its session is live and allows after termination', async () => {
    state().registerSession(
      named('live-1', 'Debug test: pkg.TestA', 'running'),
      true,
      null,
      'beginFlow',
      'target-key',
    );
    const blocked = await state().startWithConfig(
      'p1',
      { ...CFG, name: 'Debug test: pkg.TestA' },
      { starter: vi.fn(async () => sessionFor('s2')), submissionKey: 'target-key' },
    );
    expect(blocked).toBeNull();
    expect(Object.keys(state().sessionsById)).toEqual(['live-1']);

    // 旧会话结束后同一目标可再次提交（上一个会话记录保留，不覆盖历史）
    await state().stop('live-1');
    const next = await state().startWithConfig(
      'p1',
      { ...CFG, name: 'Debug test: pkg.TestA' },
      { starter: async () => sessionFor('s3'), submissionKey: 'target-key' },
    );
    expect(next?.sessionId).toBe('s3');
    expect(Object.keys(state().sessionsById).sort()).toEqual(['live-1', 's3']);
  });

  it('keeps live sessions with the same configName (does not prune running siblings)', () => {
    state().registerSession(named('live-1', 'cfg', 'running'));
    state().registerSession(named('live-2', 'cfg', 'running'));
    expect(Object.keys(state().sessionsById).sort()).toEqual(['live-1', 'live-2']);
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
