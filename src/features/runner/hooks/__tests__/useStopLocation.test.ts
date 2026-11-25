import { renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';

import { useDebugStore } from '@/features/runner/store/debugStore';
import { useProjectStore } from '@/shared/store/projectStore';
import type { DapSessionInfo } from '@/shared/types';

import { useStopLocation } from '../useStopLocation';

const REPO = '/repo';
const A = `${REPO}/src/A.java`;

function sessionWith(projectId = 'p1', status = 'stopped'): DapSessionInfo {
  return {
    sessionId: `s-${projectId}`,
    projectId,
    projectPath: REPO,
    configName: 'cfg',
    status,
  };
}

function seedSession(
  info: DapSessionInfo,
  location: { identity: string; line: number; column: number } | null,
  locationSeq = 1,
) {
  const record = useDebugStore.getState().registerSession(info);
  useDebugStore.setState({
    sessionsById: {
      ...useDebugStore.getState().sessionsById,
      [info.sessionId]: { ...record, location, locationSeq },
    },
  });
}

beforeEach(() => {
  useDebugStore.setState({ sessionsById: {}, selectedSessionIdByProject: {} });
  useProjectStore.setState({
    activeProjectId: 'p1',
    activeProject: { id: 'p1', path: REPO } as never,
  });
});

describe('useStopLocation — selected session projection', () => {
  it('returns null without a selected session', () => {
    expect(renderHook(() => useStopLocation()).result.current).toBeNull();
  });

  it('does not expose another project session stop location', () => {
    seedSession(sessionWith('other-project'), { identity: A, line: 3, column: 0 });
    expect(renderHook(() => useStopLocation()).result.current).toBeNull();
  });

  it('returns null when selected session has no stop location', () => {
    seedSession(sessionWith(), null, 2);
    expect(renderHook(() => useStopLocation()).result.current).toBeNull();
  });

  it('returns null when there is no active project', () => {
    seedSession(sessionWith(), { identity: A, line: 12, column: 4 }, 7);
    useProjectStore.setState({ activeProjectId: null, activeProject: null });
    expect(renderHook(() => useStopLocation()).result.current).toBeNull();
  });

  it('exposes the selected session location, sequence and status', () => {
    seedSession(sessionWith(), { identity: A, line: 12, column: 4 }, 7);
    expect(renderHook(() => useStopLocation()).result.current).toEqual({
      identity: A,
      line: 12,
      column: 4,
      seq: 7,
      status: 'stopped',
    });
  });

  it('keeps running status available as the consumer soft gate input', () => {
    seedSession(sessionWith('p1', 'running'), { identity: A, line: 12, column: 4 }, 7);
    expect(renderHook(() => useStopLocation()).result.current?.status).toBe('running');
  });

  it('does not expose a terminated session stop location', () => {
    seedSession(sessionWith('p1', 'terminated'), { identity: A, line: 12, column: 4 }, 7);
    expect(renderHook(() => useStopLocation()).result.current).toBeNull();
  });

  it('keeps reference identity across rerenders', () => {
    seedSession(sessionWith(), { identity: A, line: 12, column: 0 });
    const { result, rerender } = renderHook(() => useStopLocation());
    const first = result.current;
    rerender();
    rerender();
    expect(result.current).toBe(first);
  });
});
