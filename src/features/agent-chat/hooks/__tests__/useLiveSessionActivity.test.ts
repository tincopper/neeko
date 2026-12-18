import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useLiveSessionsStore } from '@/shared/store/liveSessionsStore';
import { createSessionView } from '@/testing/factories';

import { useLiveSessionActivity } from '../useLiveSessionActivity';

/**
 * 重挂载时的 streaming 指示恢复。
 *
 * 视图卸载不再结束会话，于是切走再切回时本地 `streaming` 已归零；这里读的
 * **后端 live 快照**是唯一事实 —— 它说 running 就恢复「还在跑」。
 *
 * 但快照只允许**正向恢复**（running / awaitingApproval）与**终止清理**
 * （failed / stopped）：`ready` / `unverified` 不得反向清掉本地刚置起的
 * streaming（2026-12-18 事故：静默会话的空闲快照清掉了真实会话的 running）。
 */
type SeedState = 'running' | 'awaitingApproval' | 'ready' | 'unverified' | 'failed' | 'stopped';

function seed(state: SeedState) {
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
    const sessionIdRef = { current: 's1' as string | undefined };

    renderHook(() => useLiveSessionActivity({ sessionId: 's1', sessionIdRef, setStreaming }));

    expect(setStreaming).toHaveBeenCalledWith(true);
  });

  /** 等审批也算「还在干活」：agent 没结束，指示不能消失。 */
  it('treats awaitingApproval as busy', () => {
    seed('awaitingApproval');
    const setStreaming = vi.fn();
    const sessionIdRef = { current: 's1' as string | undefined };

    renderHook(() => useLiveSessionActivity({ sessionId: 's1', sessionIdRef, setStreaming }));

    expect(setStreaming).toHaveBeenCalledWith(true);
  });

  /** ready / unverified 是「快照没宣告在跑」，不是「前端这一轮结束了」→ 不得清指示。 */
  it.each<SeedState>(['ready', 'unverified'])(
    'does not clear local streaming when the snapshot says %s',
    (state) => {
      seed(state);
      const setStreaming = vi.fn();
      const sessionIdRef = { current: 's1' as string | undefined };

      renderHook(() => useLiveSessionActivity({ sessionId: 's1', sessionIdRef, setStreaming }));

      expect(setStreaming).not.toHaveBeenCalled();
    },
  );

  /** 终止态是硬事实：清掉残留的运行指示。 */
  it.each<SeedState>(['failed', 'stopped'])(
    'clears local streaming when the snapshot says %s',
    (state) => {
      seed(state);
      const setStreaming = vi.fn();
      const sessionIdRef = { current: 's1' as string | undefined };

      renderHook(() => useLiveSessionActivity({ sessionId: 's1', sessionIdRef, setStreaming }));

      expect(setStreaming).toHaveBeenCalledWith(false);
    },
  );

  /** 没有该会话的快照（新建会话 / 快照还没到）→ 不动本地状态。 */
  it('does nothing when the snapshot has no entry for this session', () => {
    useLiveSessionsStore.setState({
      version: 1,
      hydratedAt: Date.now(),
      sessions: [createSessionView({ sessionId: 'other', kind: 'chat' })],
    });
    const setStreaming = vi.fn();
    const sessionIdRef = { current: 's1' as string | undefined };

    renderHook(() => useLiveSessionActivity({ sessionId: 's1', sessionIdRef, setStreaming }));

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
    const sessionIdRef = { current: 's1' as string | undefined };

    renderHook(() => useLiveSessionActivity({ sessionId: 's1', sessionIdRef, setStreaming }));

    expect(setStreaming).not.toHaveBeenCalled();
  });

  /** 迟到快照属于旧 sid：与当前绑定不一致时不得写指示。 */
  it('ignores a snapshot whose session id is no longer the bound one', () => {
    seed('running');
    const setStreaming = vi.fn();
    const sessionIdRef = { current: 's-bound' as string | undefined };

    renderHook(() => useLiveSessionActivity({ sessionId: 's1', sessionIdRef, setStreaming }));

    expect(setStreaming).not.toHaveBeenCalled();
  });

  /** 同一 state 的重复快照不重复写；状态变化才写，且 ready 不清 running。 */
  it('writes once per positive state and never clears on ready', () => {
    seed('running');
    const setStreaming = vi.fn();
    const sessionIdRef = { current: 's1' as string | undefined };

    const { rerender } = renderHook(() =>
      useLiveSessionActivity({ sessionId: 's1', sessionIdRef, setStreaming }),
    );
    expect(setStreaming).toHaveBeenCalledTimes(1);

    rerender();
    expect(setStreaming).toHaveBeenCalledTimes(1);

    act(() => seed('ready'));
    rerender();
    expect(setStreaming).toHaveBeenCalledTimes(1);
  });
});
