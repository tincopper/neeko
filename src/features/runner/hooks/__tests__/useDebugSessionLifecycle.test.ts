import { renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useProjectStore } from '@/shared/store/projectStore';

import { useDebugStore } from '../../store/debugStore';
import type { DapSessionInfo } from '../../types';
import { useDebugSessionLifecycle } from '../useDebugSessionLifecycle';

function session(sessionId: string, projectId: string, status = 'running'): DapSessionInfo {
  return {
    sessionId,
    projectId,
    projectPath: '/proj',
    configName: sessionId,
    status,
  };
}

function seed(...sessions: DapSessionInfo[]) {
  for (const info of sessions) useDebugStore.getState().registerSession(info, false);
}

beforeEach(() => {
  useDebugStore.setState({ sessionsById: {}, selectedSessionIdByProject: {} });
  useProjectStore.setState({ activeProjectId: 'p1', activeProject: { id: 'p1' } as never });
});

describe('useDebugSessionLifecycle — stop all live sessions of inactive projects', () => {
  it('stops every inactive project session while preserving other projects', () => {
    seed(session('a1', 'p1'), session('a2', 'p1'), session('b1', 'p2'));
    const stopSilent = vi.spyOn(useDebugStore.getState(), 'stopSilent').mockResolvedValue();

    renderHook(() => useDebugSessionLifecycle());

    expect(stopSilent).toHaveBeenCalledTimes(1);
    expect(stopSilent).toHaveBeenCalledWith('p2');
    stopSilent.mockRestore();
  });

  it('stops old project sessions when the active project changes', () => {
    seed(session('a1', 'p1'), session('a2', 'p1'));
    const stopSilent = vi.spyOn(useDebugStore.getState(), 'stopSilent').mockResolvedValue();
    const { rerender } = renderHook(() => useDebugSessionLifecycle());
    expect(stopSilent).not.toHaveBeenCalled();

    useProjectStore.setState({ activeProjectId: 'p2', activeProject: { id: 'p2' } as never });
    rerender();

    expect(stopSilent).toHaveBeenCalledWith('p1');
    stopSilent.mockRestore();
  });

  it('does not stop projects with only terminal sessions', () => {
    seed(session('a1', 'p2', 'terminated'));
    const stopSilent = vi.spyOn(useDebugStore.getState(), 'stopSilent').mockResolvedValue();
    renderHook(() => useDebugSessionLifecycle());
    expect(stopSilent).not.toHaveBeenCalled();
    stopSilent.mockRestore();
  });
});
