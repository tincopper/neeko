import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useLiveSessionsStore } from '@/shared/store/liveSessionsStore';
import { createSessionView } from '@/testing/factories';

import { useLiveSessionActivity } from '../useLiveSessionActivity';

/**
 * 重挂载时的 streaming 指示恢复。
 *
 * 视图卸载不再结束会话，于是切走再切回时本地 `streaming` 已归零；这里读的
 * **后端 live 快照**是唯一事实 —— 它说 running 就说明 agent 还在干活。
 * 断言面是「state 变化才写」，因此还要钉住「同一 state 的重复渲染不再写」。
 */
function seed(state: 'running' | 'awaitingApproval' | 'ready' | 'stopped') {
  useLiveSessionsStore.setState({
    version: 1,
    hydratedAt: Date.now(),
    sessions: [createSessionView({ sessionId: 's1', kind: 'chat', agentId: 'pi', state })],
  });
}

describe('useLiveSessionActivity', () => {
  beforeEach(() => {
    useLiveSessionsStore.setState({ version: 0, sessions: [], hydratedAt: null });
  });

  it('reports streaming when the live snapshot says running', () => {
    seed('running');
    const setStreaming = vi.fn();

    renderHook(() => useLiveSessionActivity({ sessionId: 's1', setStreaming }));

    expect(setStreaming).toHaveBeenCalledWith(true);
  });

  /** 等审批也算「还在干活」：agent 没结束，指示不能消失。 */
  it('treats awaitingApproval as busy', () => {
    seed('awaitingApproval');
    const setStreaming = vi.fn();

    renderHook(() => useLiveSessionActivity({ sessionId: 's1', setStreaming }));

    expect(setStreaming).toHaveBeenCalledWith(true);
  });

  it('clears streaming when the live snapshot says ready', () => {
    seed('ready');
    const setStreaming = vi.fn();

    renderHook(() => useLiveSessionActivity({ sessionId: 's1', setStreaming }));

    expect(setStreaming).toHaveBeenCalledWith(false);
  });

  /** 没有该会话的快照（新建会话 / 快照还没到）→ 不动本地状态。 */
  it('does nothing when the snapshot has no entry for this session', () => {
    useLiveSessionsStore.setState({
      version: 1,
      hydratedAt: Date.now(),
      sessions: [createSessionView({ sessionId: 'other', kind: 'chat' })],
    });
    const setStreaming = vi.fn();

    renderHook(() => useLiveSessionActivity({ sessionId: 's1', setStreaming }));

    expect(setStreaming).not.toHaveBeenCalled();
  });

  /** `kind` 参与匹配：terminal 会话用了同一个 id 也不能被当成 chat 的状态。 */
  it('matches on kind as well as id', () => {
    useLiveSessionsStore.setState({
      version: 1,
      hydratedAt: Date.now(),
      sessions: [createSessionView({ sessionId: 's1', kind: 'terminal', state: 'running' })],
    });
    const setStreaming = vi.fn();

    renderHook(() => useLiveSessionActivity({ sessionId: 's1', setStreaming }));

    expect(setStreaming).not.toHaveBeenCalled();
  });

  /** state 变化（running → ready）才写一次；同一 state 的重复渲染不再写。 */
  it('writes only when the live state actually changes', () => {
    seed('running');
    const setStreaming = vi.fn();

    const { rerender } = renderHook(() =>
      useLiveSessionActivity({ sessionId: 's1', setStreaming }),
    );
    expect(setStreaming).toHaveBeenCalledTimes(1);

    rerender();
    expect(setStreaming).toHaveBeenCalledTimes(1);

    act(() => seed('ready'));
    rerender();
    expect(setStreaming).toHaveBeenCalledTimes(2);
    expect(setStreaming).toHaveBeenLastCalledWith(false);
  });
});
