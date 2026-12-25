import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({ refreshWorkItemTeamRun: vi.fn() }));

vi.mock('../../api/workItemsApi', () => api);

import { flushMicrotasks } from '@/testing/async';

import type { TeamRunRefreshResult, WorkItemRun } from '../../types';
import { useTeamRunSnapshots } from '../useTeamRunSnapshots';

function result(runId: string, label: string): TeamRunRefreshResult {
  const run: WorkItemRun = {
    id: runId,
    workItemId: 'wi_1',
    mode: 'team',
    ref: { kind: 'team', id: `team-${runId}`, sub: null },
    snapshot: { state: 'running', label, capturedAt: 1 },
    createdAt: 1,
  };
  return {
    run,
    target: {
      teamId: `team-${runId}`,
      teamName: label,
      projectId: 'p1',
      workspaceWorktree: null,
    },
  };
}

beforeEach(() => {
  api.refreshWorkItemTeamRun.mockReset();
});

describe('useTeamRunSnapshots', () => {
  it('局部刷新失败时保留该 run 上一次成功的快照与团队地址', async () => {
    let partialFailure = false;
    api.refreshWorkItemTeamRun.mockImplementation((runId: string) => {
      if (partialFailure && runId === 'run_2') return Promise.reject(new Error('team unavailable'));
      return Promise.resolve(
        result(runId, partialFailure ? `${runId} updated` : `${runId} initial`),
      );
    });

    const { result: hook } = renderHook(() => useTeamRunSnapshots(['run_1', 'run_2']));
    await act(async () => {
      await flushMicrotasks();
    });
    expect(hook.current.byRunId.run_2?.target?.teamId).toBe('team-run_2');

    partialFailure = true;
    act(() => {
      hook.current.refresh();
    });

    await act(async () => {
      await flushMicrotasks();
    });
    expect(hook.current.byRunId.run_1?.run.snapshot.label).toBe('run_1 updated');
    expect(hook.current.byRunId.run_2?.run.snapshot.label).toBe('run_2 initial');
    expect(hook.current.byRunId.run_2?.target?.teamId).toBe('team-run_2');
  });

  it('旧记录缺少项目身份时不把团队地址交给当前项目', async () => {
    const refreshed = result('run_legacy', 'legacy team');
    refreshed.target.projectId = '';
    api.refreshWorkItemTeamRun.mockResolvedValue(refreshed);

    const { result: hook } = renderHook(() => useTeamRunSnapshots(['run_legacy']));

    await act(async () => {
      await flushMicrotasks();
    });
    expect(hook.current.byRunId.run_legacy).toBeDefined();
    expect(hook.current.byRunId.run_legacy.target).toBeNull();
    expect(hook.current.byRunId.run_legacy.run.snapshot.state).toBe('unknown');
    expect(hook.current.byRunId.run_legacy.run.snapshot.label).toBe('No longer available');
  });

  it('切换工作项的 run 集合时不保留旧团队地址', async () => {
    api.refreshWorkItemTeamRun.mockImplementation((runId: string) =>
      Promise.resolve(result(runId, runId)),
    );

    const { result: hook, rerender } = renderHook(
      ({ ids }: { ids: readonly string[] }) => useTeamRunSnapshots(ids),
      { initialProps: { ids: ['run_old'] } },
    );
    await act(async () => {
      await flushMicrotasks();
    });
    expect(hook.current.byRunId.run_old).toBeDefined();

    rerender({ ids: ['run_new'] });
    await act(async () => {
      await flushMicrotasks();
    });
    expect(hook.current.byRunId.run_new).toBeDefined();
    expect(hook.current.byRunId.run_old).toBeUndefined();
  });
});
