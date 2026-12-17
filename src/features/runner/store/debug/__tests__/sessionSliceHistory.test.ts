// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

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
