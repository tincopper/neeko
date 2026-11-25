// @vitest-environment node
import { beforeEach, describe, expect, it } from 'vitest';

import type { DapSessionInfo } from '../../../types';
import { useDebugStore } from '../../debugStore';

const P1 = 'p1';
const P2 = 'p2';

function session(sessionId: string, projectId: string): DapSessionInfo {
  return {
    sessionId,
    projectId,
    projectPath: '/proj',
    configName: sessionId,
    status: 'running',
  };
}

beforeEach(() => {
  useDebugStore.setState({
    sessionsById: {},
    selectedSessionIdByProject: {},
    projectDiagnostics: {},
    pendingLaunchLinesByProject: {},
  });
});

describe('consoleSlice session-local output', () => {
  it('keeps output attached to the session that emitted it', () => {
    useDebugStore.getState().registerSession(session('s1', P1));
    useDebugStore.getState().registerSession(session('s2', P1));
    useDebugStore.getState().pushSessionConsole('s1', 'err', 'A failed');
    useDebugStore.getState().pushSessionConsole('s2', 'err', 'B failed');

    expect(useDebugStore.getState().sessionsById.s1.consoleLines.map((line) => line.text)).toEqual([
      'A failed',
    ]);
    expect(useDebugStore.getState().sessionsById.s2.consoleLines.map((line) => line.text)).toEqual([
      'B failed',
    ]);
  });

  it('deduplicates adjacent system lines only inside one session', () => {
    useDebugStore.getState().registerSession(session('s1', P1));
    useDebugStore.getState().registerSession(session('s2', P1));
    useDebugStore.getState().pushSessionConsole('s1', 'sys', 'Starting: cfg…');
    useDebugStore.getState().pushSessionConsole('s1', 'sys', 'Starting: cfg…');
    useDebugStore.getState().pushSessionConsole('s2', 'sys', 'Starting: cfg…');

    expect(useDebugStore.getState().sessionsById.s1.consoleLines).toHaveLength(1);
    expect(useDebugStore.getState().sessionsById.s2.consoleLines).toHaveLength(1);
  });

  it('keeps project diagnostics separate until a launch gets a session id', () => {
    useDebugStore.getState().beginLaunch(P1);
    useDebugStore.getState().pushLaunchConsole(P1, 'err', 'Build failed');
    useDebugStore.getState().registerSession(session('s1', P1));
    useDebugStore.getState().completeLaunch(P1, 's1');

    expect(useDebugStore.getState().projectDiagnostics[P1] ?? []).toEqual([]);
    expect(useDebugStore.getState().sessionsById.s1.consoleLines.map((line) => line.text)).toEqual([
      'Build failed',
    ]);
  });

  it('caps each session independently', () => {
    useDebugStore.getState().registerSession(session('s1', P1));
    useDebugStore.getState().registerSession(session('s2', P2));
    for (let i = 1; i <= 201; i += 1) {
      useDebugStore.getState().pushSessionConsole('s1', 'out', `p1-${i}`);
    }
    for (let i = 1; i <= 3; i += 1) {
      useDebugStore.getState().pushSessionConsole('s2', 'out', `p2-${i}`);
    }

    const p1 = useDebugStore.getState().sessionsById.s1.consoleLines;
    const p2 = useDebugStore.getState().sessionsById.s2.consoleLines;
    expect(p1).toHaveLength(200);
    expect(p1[0].text).toBe('p1-2');
    expect(p2.map((line) => line.text)).toEqual(['p2-1', 'p2-2', 'p2-3']);
  });
});
