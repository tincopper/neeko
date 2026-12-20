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
    expect(sessionRecord().lastLaunch?.recipe.kind).toBe('config');
    await state().rerun('p1', 's1');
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

  it('stores a data recipe and replays it through the recipe dispatcher', async () => {
    dapStartSessionConfig.mockResolvedValueOnce(sessionFor('s1'));
    await state().startWithConfig('p1', CFG);
    expect(dapStartSessionConfig).toHaveBeenCalledTimes(1);

    await state().rerun('p1', 's1');

    expect(sessionRecord().lastLaunch?.recipe.kind).toBe('config');
    expect(dapStartSessionConfig).toHaveBeenCalledTimes(2);
  });

  it('keeps each session launch intent when another session is stopped', async () => {
    await state().start('p1');
    await state().startWithConfig('p1', { ...CFG, name: 'cfg2' });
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
    await state().startWithConfig('p1', { ...CFG, name: 'cfg2' });

    expect(Object.keys(state().sessionsById)).toEqual(['s1', 's2']);
    expect(state().sessionsById.s1.info.status).toBe('running');
    expect(state().selectedSessionIdByProject.p1).toBe('s2');
  });

  it('reruns only the explicitly targeted session recipe', async () => {
    await state().start('p1');
    state().setLastLaunch(
      {
        projectId: 'p1',
        label: 'target',
        recipe: {
          kind: 'config',
          projectId: 'p1',
          config: CFG,
          originSource: null,
        },
      },
      's1',
    );

    await state().rerun('p1', 's1');
    expect(dapStartSessionConfig).toHaveBeenCalledTimes(1);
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
