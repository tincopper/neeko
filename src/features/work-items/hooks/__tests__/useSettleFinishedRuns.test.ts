import { renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { SessionView } from '@/shared/types/liveSessions';

import { refreshWorkItemRun } from '../../api/workItemsApi';
import type { WorkItemRun } from '../../types';
import { useSettleFinishedRuns } from '../useSettleFinishedRuns';

vi.mock('../../api/workItemsApi', () => ({
  refreshWorkItemRun: vi.fn(() => Promise.resolve({})),
}));

const api = vi.mocked({ refreshWorkItemRun });

beforeEach(() => {
  api.refreshWorkItemRun.mockClear();
});

function run(overrides: Partial<WorkItemRun> = {}): WorkItemRun {
  return {
    id: 'run_1',
    workItemId: 'wi_1',
    mode: 'single',
    ref: { kind: 'session', id: 'tab_1', sub: null },
    snapshot: { state: 'running', label: 'opencode', capturedAt: 1_700_000_000_000 },
    createdAt: 1_700_000_000_000,
    ...overrides,
  };
}

function session(state: SessionView['state']): SessionView {
  return {
    sessionId: 'pty_1',
    kind: 'terminal',
    attribution: { kind: 'user' },
    agentId: 'opencode',
    workspaceKey: 'p1',
    title: 'OpenCode',
    titleSource: 'prompt',
    state,
    startedAt: '2026-11-27T10:00:00Z',
    updatedAt: '2026-11-27T10:00:00Z',
    turnCount: 1,
    hasUserInput: true,
  };
}

function mount(
  runs: WorkItemRun[],
  sessions: Map<string, SessionView | null>,
  onSettled = vi.fn(),
): void {
  renderHook(() => useSettleFinishedRuns(runs, sessions, onSettled));
}

describe('useSettleFinishedRuns', () => {
  it('会话结束（stopped）回报 done，并通知宿主重读', async () => {
    const onSettled = vi.fn();
    mount([run()], new Map([['run_1', session('stopped')]]), onSettled);

    await vi.waitFor(() =>
      expect(api.refreshWorkItemRun).toHaveBeenCalledWith('run_1', 'done', 'opencode'),
    );
    await vi.waitFor(() => expect(onSettled).toHaveBeenCalled());
  });

  it('执行域报错回报 failed（不把失败画成完成）', async () => {
    mount([run()], new Map([['run_1', session('failed')]]));

    await vi.waitFor(() =>
      expect(api.refreshWorkItemRun).toHaveBeenCalledWith('run_1', 'failed', 'opencode'),
    );
  });

  it('还在跑 / 等审批 / 空闲时不回报（agent 还活着）', () => {
    for (const state of ['running', 'awaitingApproval', 'ready'] as const) {
      api.refreshWorkItemRun.mockClear();
      mount([run()], new Map([['run_1', session(state)]]));
      expect(api.refreshWorkItemRun).not.toHaveBeenCalled();
    }
  });

  it('执行域里查不到这条会话（null）时不猜状态', () => {
    mount([run()], new Map([['run_1', null]]));
    expect(api.refreshWorkItemRun).not.toHaveBeenCalled();
  });

  it('快照已是终态（已经报过）时不再回报', () => {
    mount(
      [run({ snapshot: { state: 'done', label: 'opencode', capturedAt: 1 } })],
      new Map([['run_1', session('stopped')]]),
    );
    expect(api.refreshWorkItemRun).not.toHaveBeenCalled();
  });

  it('同一个 run 只回报一次（重复渲染不重复 IPC）', () => {
    const sessions = new Map<string, SessionView | null>([['run_1', session('stopped')]]);
    const { rerender } = renderHook(() => useSettleFinishedRuns([run()], sessions, vi.fn()));

    rerender();
    rerender();

    expect(api.refreshWorkItemRun).toHaveBeenCalledTimes(1);
  });

  it('team 记录不走这条路（它的快照由后端团队刷新写）', () => {
    mount(
      [run({ mode: 'team', ref: { kind: 'team', id: 'team_1', sub: null } })],
      new Map([['run_1', session('stopped')]]),
    );
    expect(api.refreshWorkItemRun).not.toHaveBeenCalled();
  });
});
