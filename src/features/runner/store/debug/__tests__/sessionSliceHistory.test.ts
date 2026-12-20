// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useWorkspaceStore } from '@/shared/store/workspaceStore';

import type * as DebugApi from '../../../api/debugApi';
import type { DapSessionInfo, LaunchConfig } from '../../../types';
import { useDebugStore } from '../../debugStore';
import { createSessionRecord } from '../sessionRecord';
import { waitForNoLiveSubmission, LIVE_SESSION_WAIT_TIMEOUT_MS } from '../sessionSelectors';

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

    // 同名终态旧记录被剪掉（列表里同一测试只留最新一条），异名历史保留。
    expect(Object.keys(state().sessionsById).sort()).toEqual(['new', 'other']);
    expect(state().selectedSessionIdByProject.p1).toBe('new');
  });

  it('prunes same-name terminal history when registering over an event-created placeholder', () => {
    state().registerSession(named('old-1', 'Debug test: pkg.TestA', 'terminated'));
    // 事件先于 invoke 响应到达时 eventsSlice 先建占位记录（configName 空、status starting），
    // 随后的 registerSession 走同 id 合并——同名终态旧记录仍须被剪掉。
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
    // live-2 仍在跑：live-1 的终态记录与 live-2 并存（不剪 live）。
    expect(Object.keys(state().sessionsById).sort()).toEqual(['live-1', 'live-2']);

    await state().stop('live-2');
    // 最后一个终态时剪掉先结束的同名终态记录——列表只留最新一条。
    expect(Object.keys(state().sessionsById)).toEqual(['live-2']);
  });

  it('does not prune sessions with an empty configName (placeholder sessions)', () => {
    state().registerSession(named('old-1', '', 'terminated'));
    state().registerSession(named('new', '', 'running'));

    expect(Object.keys(state().sessionsById).sort()).toEqual(['new', 'old-1']);
  });

  it('waits for the live same-configName session to end before launching again', async () => {
    dapStartSession.mockResolvedValueOnce({ ...sessionFor('s1'), configName: CFG.name });
    dapStartSessionConfig.mockResolvedValueOnce({ ...sessionFor('s2'), configName: CFG.name });
    await state().start('p1');

    const pending = state().startWithConfig('p1', CFG);
    await Promise.resolve();
    await Promise.resolve();
    // 前一个同名会话仍在运行：不启动、不覆盖，排队等待。
    expect(dapStartSessionConfig).not.toHaveBeenCalled();
    expect(Object.keys(state().sessionsById)).toEqual(['s1']);

    await state().stop('s1');
    const result = await pending;

    expect(result?.sessionId).toBe('s2');
    expect(dapStartSessionConfig).toHaveBeenCalledTimes(1);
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
    dapStartSessionConfig.mockResolvedValueOnce(sessionFor('s3'));
    const pending = state().startWithConfig(
      'p1',
      { ...CFG, name: 'Debug test: pkg.TestA' },
      {
        submissionKey: 'target-key',
      },
    );
    await Promise.resolve();
    await Promise.resolve();
    expect(dapStartSessionConfig).not.toHaveBeenCalled();
    expect(Object.keys(state().sessionsById)).toEqual(['live-1']);

    // 旧会话结束（终态）后排队中的提交才继续；新会话与旧记录同 submissionKey，
    // 注册时剪掉旧终态记录（列表只留最新一条）。
    await state().stop('live-1');
    const next = await pending;
    expect(next?.sessionId).toBe('s3');
    expect(dapStartSessionConfig).toHaveBeenCalledTimes(1);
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

describe('waitForNoLiveSubmission', () => {
  const named = (sessionId: string, configName: string, status: string): DapSessionInfo => ({
    sessionId,
    projectId: 'p1',
    projectPath: '/proj',
    configName,
    status,
  });

  it('resolves immediately when nothing is live', async () => {
    await expect(
      waitForNoLiveSubmission(useDebugStore, 'p1', { configName: 'cfg' }),
    ).resolves.toBeUndefined();
  });

  it('unblocks when the live session reaches a terminal status', async () => {
    state().registerSession(named('live-1', 'cfg', 'running'));
    const pending = waitForNoLiveSubmission(useDebugStore, 'p1', {
      configName: 'cfg',
      timeoutMs: false,
    });

    await state().stop('live-1');
    await expect(pending).resolves.toBeUndefined();
  });

  it('rejects on timeout instead of hanging forever on a stuck session', async () => {
    state().registerSession(named('stuck', 'cfg', 'running'));
    await expect(
      waitForNoLiveSubmission(useDebugStore, 'p1', { configName: 'cfg', timeoutMs: 20 }),
    ).rejects.toThrow('Timed out waiting');
  });

  it('rejects with AbortError when the signal aborts', async () => {
    state().registerSession(named('live-1', 'cfg', 'running'));
    const controller = new AbortController();
    const pending = waitForNoLiveSubmission(useDebugStore, 'p1', {
      configName: 'cfg',
      timeoutMs: false,
      signal: controller.signal,
    });
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
  });
});
