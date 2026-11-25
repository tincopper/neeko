// @vitest-environment node
import { listen } from '@tauri-apps/api/event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { DAP_EVENT, DAP_SESSION_STATUS_EVENT } from '@/shared/events';

import type { DapSessionInfo } from '../../../types';
import { useDebugStore } from '../../debugStore';

type StatusListener = (event: { payload: DapSessionInfo }) => void;

async function grabStatusListener(): Promise<StatusListener> {
  await useDebugStore.getState().subscribeEvents();
  const call = vi.mocked(listen).mock.calls.find(([name]) => name === DAP_SESSION_STATUS_EVENT);
  if (!call) throw new Error('dap-session-status listener not registered');
  return call[1] as unknown as StatusListener;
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
  useDebugStore.setState({ sessionsById: {}, selectedSessionIdByProject: {} });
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
});
