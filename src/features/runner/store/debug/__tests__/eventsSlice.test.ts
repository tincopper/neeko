// @vitest-environment node
import { listen } from '@tauri-apps/api/event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { DAP_EVENT, DAP_SESSION_STATUS_EVENT } from '@/shared/events';
import { useBottomPanelStore } from '@/shared/store/bottomPanelStore';
import type { ProjectId } from '@/shared/utils/workspaceRef';
import { resetUiState, uiBottomPanelOwner } from '@/testing/uiState';

import type { DapSessionInfo } from '../../../types';
import { useDebugStore } from '../../debugStore';

type StatusListener = (event: { payload: DapSessionInfo }) => void;

type DapEventListener = (event: {
  payload: { sessionId: string; projectId: string; kind: string; body: unknown };
}) => void;

async function grabStatusListener(): Promise<StatusListener> {
  await useDebugStore.getState().subscribeEvents();
  const call = vi.mocked(listen).mock.calls.find(([name]) => name === DAP_SESSION_STATUS_EVENT);
  if (!call) throw new Error('dap-session-status listener not registered');
  return call[1] as unknown as StatusListener;
}

async function grabDapListener(): Promise<DapEventListener> {
  await useDebugStore.getState().subscribeEvents();
  const call = vi.mocked(listen).mock.calls.find(([name]) => name === DAP_EVENT);
  if (!call) throw new Error('dap-event listener not registered');
  return call[1] as unknown as DapEventListener;
}

/** 一条 DAP stdout 输出（`eventsSlice` 里唯一会碰底部槽位的分支）。 */
function dapOutput(sessionId: string, text = 'hello'): Parameters<DapEventListener>[0] {
  return {
    payload: {
      sessionId,
      projectId: 'p1',
      kind: 'output',
      body: { output: text, category: 'stdout' },
    },
  };
}

function info(sessionId: string, status: string): DapSessionInfo {
  return {
    sessionId,
    projectId: 'p1',
    projectPath: '/proj',
    configName: sessionId,
    status,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  useDebugStore.setState({
    sessionsById: {},
    selectedSessionIdByProject: {},
    earlyTerminalSessionIds: {},
  });
  // 底部槽位状态是真实容器（`bottomPanelStore` 只是无状态 facade），不复位会串用例。
  resetUiState('p1' as ProjectId);
});

describe('eventsSlice session identity routing', () => {
  it('ignores terminal status for an unknown session', async () => {
    const handler = await grabStatusListener();
    handler({ payload: info('dead', 'terminated') });
    expect(useDebugStore.getState().sessionsById).toEqual({});
  });

  it('routes status and output only to the matching session without changing selection', async () => {
    useDebugStore.getState().registerSession(info('s1', 'stopped'));
    useDebugStore.getState().registerSession(info('s2', 'running'));
    useDebugStore.getState().selectSession('s1');
    const statusHandler = await grabStatusListener();
    const eventCall = vi.mocked(listen).mock.calls.find(([name]) => name === DAP_EVENT);
    if (!eventCall) throw new Error('dap-event listener not registered');
    const eventHandler = eventCall[1] as (event: {
      payload: { sessionId: string; projectId: string; kind: string; body: unknown };
    }) => void;

    statusHandler({ payload: info('s2', 'terminated') });
    eventHandler({
      payload: {
        sessionId: 's2',
        projectId: 'p1',
        kind: 'output',
        body: { output: 'only B', category: 'stdout' },
      },
    });

    const state = useDebugStore.getState();
    expect(state.sessionsById.s1.info.status).toBe('stopped');
    expect(state.sessionsById.s1.consoleLines).toEqual([]);
    expect(state.sessionsById.s2.info.status).toBe('terminated');
    expect(state.sessionsById.s2.consoleLines.map((line) => line.text)).toEqual(['only B']);
    expect(state.selectedSessionIdByProject.p1).toBe('s1');
  });

  it('hydrates a non-terminal status event before the command response', async () => {
    const handler = await grabStatusListener();
    handler({ payload: info('s2', 'starting') });

    expect(useDebugStore.getState().sessionsById.s2.info.sessionId).toBe('s2');
    expect(useDebugStore.getState().sessionsById.s2.info.status).toBe('starting');
  });

  it('prunes same-name terminal history when a status event creates the session record', async () => {
    useDebugStore.getState().registerSession({
      ...info('old-1', 'terminated'),
      configName: 'Debug test: pkg.TestA',
    });
    const handler = await grabStatusListener();

    handler({
      payload: { ...info('new', 'running'), configName: 'Debug test: pkg.TestA' },
    });

    // 状态事件直建记录也走同一去重：同名终态旧记录被剪，列表只留最新一条。
    expect(Object.keys(useDebugStore.getState().sessionsById)).toEqual(['new']);
  });

  it('prunes the earlier same-name terminal when a sibling session terminates via event', async () => {
    useDebugStore.getState().registerSession({
      ...info('live-1', 'running'),
      configName: 'Debug test: pkg.TestA',
    });
    useDebugStore.getState().registerSession({
      ...info('live-2', 'running'),
      configName: 'Debug test: pkg.TestA',
    });
    const handler = await grabStatusListener();

    handler({
      payload: { ...info('live-2', 'terminated'), configName: 'Debug test: pkg.TestA' },
    });
    // live-1 仍在跑，两条并存（不剪 live）。
    expect(Object.keys(useDebugStore.getState().sessionsById).sort()).toEqual(['live-1', 'live-2']);

    handler({
      payload: { ...info('live-1', 'terminated'), configName: 'Debug test: pkg.TestA' },
    });
    // 后结束的这条成为最新终态，先结束的同名终态被剪。
    expect(Object.keys(useDebugStore.getState().sessionsById)).toEqual(['live-1']);
  });
});

/**
 * 症状 2 的回归钉（缺陷本体 = 这条路径曾用 `beginFlow` 语义）。
 *
 * 每条 DAP stdout/stderr 都会给会话所属项目下一次「打开底部面板」命令。若它是**新起点**
 * 语义（`beginFlow`），仍在吐输出的后台会话就会把用户刚刚关掉的面板一条条抢回来。
 * 两半都必须钉住：既不能抢回，也不能修成「永远不开」。
 */
describe('eventsSlice — DAP 输出尊重用户否决位', () => {
  it('should_not_reopen_user_closed_panel_on_dap_output', async () => {
    // 用户否决：显式关闭 ⇒ 写否决位（`bottomPanelLocked = true`）
    useDebugStore.getState().registerSession(info('s1', 'running'));
    useBottomPanelStore.getState().closePanel('p1' as ProjectId, 'debug');
    expect(uiBottomPanelOwner('p1' as ProjectId)).toBeNull();

    const onDap = await grabDapListener();
    onDap(dapOutput('s1'));

    // 撤销修复（eventsSlice 改回 `beginFlow`）时这里会变红
    expect(uiBottomPanelOwner('p1' as ProjectId)).toBeNull();
  });

  it('should_open_panel_on_dap_output_when_never_closed', async () => {
    useDebugStore.getState().registerSession(info('s1', 'running'));
    // 「从未打开过」= 用户没有否决任何东西（`registerSession` 自己的 beginFlow 也清掉）
    resetUiState('p1' as ProjectId);
    expect(uiBottomPanelOwner('p1' as ProjectId)).toBeNull();

    const onDap = await grabDapListener();
    onDap(dapOutput('s1'));

    // 输出到达仍会打开（不是「永远不开」）；debug 的 openPanel 落在 'debug' 槽
    expect(uiBottomPanelOwner('p1' as ProjectId)).toBe('debug');
  });
});

describe('eventsSlice terminal status is sticky', () => {
  it('ignores late non-terminal session-status updates after termination', async () => {
    useDebugStore.getState().registerSession(info('s1', 'running'));
    const statusHandler = await grabStatusListener();

    statusHandler({ payload: info('s1', 'terminated') });
    statusHandler({ payload: info('s1', 'running') });

    expect(useDebugStore.getState().sessionsById.s1.info.status).toBe('terminated');
  });

  it('ignores late continued / stopped events after termination', async () => {
    useDebugStore.getState().registerSession(info('s1', 'running'));
    const dapHandler = await grabDapListener();

    dapHandler({
      payload: { sessionId: 's1', projectId: 'p1', kind: 'terminated', body: {} },
    });
    dapHandler({
      payload: { sessionId: 's1', projectId: 'p1', kind: 'continued', body: {} },
    });
    dapHandler({
      payload: {
        sessionId: 's1',
        projectId: 'p1',
        kind: 'stopped',
        body: { reason: 'breakpoint' },
      },
    });

    expect(useDebugStore.getState().sessionsById.s1.info.status).toBe('terminated');
  });
});

describe('eventsSlice early terminal tombstones', () => {
  it('applies a terminated status event that arrives before the session is registered', async () => {
    const statusHandler = await grabStatusListener();

    statusHandler({ payload: info('early-1', 'terminated') });
    expect(useDebugStore.getState().sessionsById['early-1']).toBeUndefined();

    useDebugStore.getState().registerSession(info('early-1', 'running'));

    const record = useDebugStore.getState().sessionsById['early-1'];
    expect(record.info.status).toBe('terminated');
    expect(record.consoleLines.map((line) => line.text)).toContain('Session terminated');
    expect(useDebugStore.getState().earlyTerminalSessionIds['early-1']).toBeUndefined();
  });

  it('applies a terminated DAP event that arrives before the session is registered', async () => {
    const dapHandler = await grabDapListener();

    dapHandler({
      payload: { sessionId: 'early-2', projectId: 'p1', kind: 'terminated', body: {} },
    });

    useDebugStore.getState().registerSession(info('early-2', 'running'));

    expect(useDebugStore.getState().sessionsById['early-2'].info.status).toBe('terminated');
  });
});
