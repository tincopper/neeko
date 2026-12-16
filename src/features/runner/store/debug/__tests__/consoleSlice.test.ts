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
    buildProgressByProject: {},
    projectErrors: {},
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

describe('consoleSlice clearConsole', () => {
  it('clears current project diagnostics, pending launch log and selected session output only', () => {
    useDebugStore.getState().registerSession(session('s1', P1));
    useDebugStore.getState().registerSession(session('s2', P2), false);
    useDebugStore.getState().pushLaunchConsole(P1, 'out', 'P1 build log');
    useDebugStore.getState().pushLaunchConsole(P2, 'out', 'P2 build log');
    useDebugStore.getState().pushSessionConsole('s1', 'out', 's1 output');
    useDebugStore.getState().pushSessionConsole('s2', 'out', 's2 output');
    useDebugStore.setState({
      projectErrors: { [P1]: 'boom', [P2]: 'keep' },
    });

    useDebugStore.getState().clearConsole(P1, 's1');

    const state = useDebugStore.getState();
    expect(state.projectDiagnostics[P1] ?? []).toEqual([]);
    expect(state.pendingLaunchLinesByProject[P1] ?? []).toEqual([]);
    expect(state.sessionsById.s1.consoleLines).toEqual([]);
    // 其他项目 / 会话 / 错误横幅不受影响
    expect(state.projectDiagnostics[P2].map((line) => line.text)).toEqual(['P2 build log']);
    expect(state.sessionsById.s2.consoleLines.map((line) => line.text)).toEqual(['s2 output']);
    expect(state.projectErrors[P1]).toBe('boom');
    expect(state.projectErrors[P2]).toBe('keep');
  });

  it('defaults to the selected session for the project and tolerates no selection', () => {
    useDebugStore.getState().registerSession(session('s1', P1));
    useDebugStore.getState().selectSession('s1');
    useDebugStore.getState().pushSessionConsole('s1', 'out', 'line');
    useDebugStore.getState().clearConsole(P1);
    expect(useDebugStore.getState().sessionsById.s1.consoleLines).toEqual([]);

    useDebugStore.setState({ selectedSessionIdByProject: {} });
    expect(() => useDebugStore.getState().clearConsole(P1)).not.toThrow();
  });
});

describe('consoleSlice build progress', () => {
  it('tracks build progress per project and clears it', () => {
    useDebugStore.getState().beginBuild(P1, 'Building test binary…');
    expect(useDebugStore.getState().buildProgressByProject[P1]?.label).toBe(
      'Building test binary…',
    );
    expect(typeof useDebugStore.getState().buildProgressByProject[P1]?.startedAt).toBe('number');

    useDebugStore.getState().endBuild(P1);
    expect(useDebugStore.getState().buildProgressByProject[P1]).toBeUndefined();
    expect(() => useDebugStore.getState().endBuild(P1)).not.toThrow();
  });
});
