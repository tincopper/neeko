/**
 * 会话生命周期 hook 的关键行为（`renderHook` 直测）。
 *
 * 此前只有静态源码扫描护栏，测的是「代码里有这行字符串」而不是行为 ——
 * 那类断言在重构（改名、抽函数）时误报，在真缺陷（顺序、漏清理）上不报。
 *
 * 这些用例都是**真机缺陷**的钉子：
 * 1. 切 agent 必须先把旧会话交还后端（否则每切一次泄漏一个 agent 子进程）。
 * 2. 静默会话必须带上已选模型（否则 ACP 的 `create()` 预切分支拿不到 model_id）。
 * 3. 首次落定 agent 也要开会话（否则选择器直到发第一条消息才出现）。
 * 4. **迟到的静默会话结果不得覆盖新会话**（先发起 A、切到 B、A 才返回）。
 * 5. 恢复（外部接管）必须换代 + 收掉旧会话，且 `bindSession` 是唯一写入点。
 * 6. 重挂载（首次落定但 tab 已带 session）**保留**会话：既不清也不重开。
 */
import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { deferred, flushMicrotasks } from '@/testing/async';

vi.mock('../../api/agentChatApi', () => ({
  openAgentChat: vi.fn(() => Promise.resolve('sid-new')),
  cancelAgentStream: vi.fn(() => Promise.resolve()),
}));

import { cancelAgentStream, openAgentChat } from '../../api/agentChatApi';
import { useAgentSessionLifecycle, type SessionToken } from '../useAgentSessionLifecycle';

const baseParams = {
  tabKey: 'tab-key',
  tabId: 'tab-1',
  initialSessionId: undefined as string | undefined,
  modelId: undefined as string | undefined,
};

describe('useAgentSessionLifecycle', () => {
  beforeEach(() => {
    vi.mocked(openAgentChat).mockReset();
    vi.mocked(openAgentChat).mockImplementation(() => Promise.resolve('sid-new'));
    vi.mocked(cancelAgentStream).mockReset();
    vi.mocked(cancelAgentStream).mockImplementation(() => Promise.resolve());
  });

  /** 首次落定 agent（空 → 有值）就必须开会话，否则选择器要到发消息才出现。 */
  it('opens a silent session when the agent first settles', async () => {
    renderHook(() => useAgentSessionLifecycle({ ...baseParams, agentId: 'pi' }));

    await act(async () => {
      await flushMicrotasks();
    });
    expect(openAgentChat).toHaveBeenCalledTimes(1);
    expect(vi.mocked(openAgentChat).mock.calls[0][0]).toMatchObject({ agentId: 'pi' });
  });

  /** `agentId` 仍为空（用户还没选）→ 不建会话。 */
  it('does nothing while the agent is still unset', async () => {
    renderHook(() => useAgentSessionLifecycle({ ...baseParams, agentId: undefined }));
    await Promise.resolve();
    expect(openAgentChat).not.toHaveBeenCalled();
  });

  /**
   * **切 agent 必须先 cancel 旧会话**。
   *
   * 只把 sessionId 置空不会让后端知道会话已废弃：它仍注册在
   * `AgentChatManager`，子进程继续存活，而前端永远拿不回那个 id 去取消。
   */
  it('cancels the previous session before opening a new one', async () => {
    const { rerender } = renderHook(
      (props: { agentId: string }) =>
        useAgentSessionLifecycle({ ...baseParams, agentId: props.agentId }),
      { initialProps: { agentId: 'pi' } },
    );

    // 等首个静默会话建好（此时 sessionIdRef = sid-new）
    await act(async () => {
      await flushMicrotasks();
    });
    expect(openAgentChat).toHaveBeenCalledTimes(1);

    act(() => {
      rerender({ agentId: 'opencode' });
    });

    await act(async () => {
      await flushMicrotasks();
    });
    expect(cancelAgentStream).toHaveBeenCalledWith('sid-new');
    // 取消与新会话各发生一次，顺序由 discardSession 的结构保证
    await act(async () => {
      await flushMicrotasks();
    });
    expect(openAgentChat).toHaveBeenCalledTimes(2);
  });

  /** 值没变（重复渲染）→ 不重复开会话、不误取消。 */
  it('does not churn when the agent value is unchanged', async () => {
    const { rerender } = renderHook(
      (props: { agentId: string }) =>
        useAgentSessionLifecycle({ ...baseParams, agentId: props.agentId }),
      { initialProps: { agentId: 'pi' } },
    );
    await act(async () => {
      await flushMicrotasks();
    });
    expect(openAgentChat).toHaveBeenCalledTimes(1);

    act(() => {
      rerender({ agentId: 'pi' });
    });

    expect(cancelAgentStream).not.toHaveBeenCalled();
    expect(openAgentChat).toHaveBeenCalledTimes(1);
  });

  /**
   * **迟到的静默会话结果不得覆盖新会话**。
   *
   * 序列（真机复现的形态）：A 的 `openAgentChat` 还没返回 → 用户切到 B → B 先返回并绑定
   * → A 才返回。旧实现直接 `sessionIdRef.current = sid`，于是当前 agent 是 B、会话却是
   * A 的 —— 之后每个 `agent_stream` 都把 B 的 prompt 投进 A 的子进程。
   *
   * 新实现给每次 open 分配代号；过期结果由 `bindSession` 拒绝**并取消后端会话**
   *（只丢前端 id 会泄漏子进程）。
   */
  it('cancels and ignores a late silent-session result from a previous agent', async () => {
    const slowA = deferred<string>();
    const fastB = deferred<string>();
    vi.mocked(openAgentChat)
      .mockImplementationOnce(() => slowA.promise)
      .mockImplementationOnce(() => fastB.promise);

    const { result, rerender } = renderHook(
      (props: { agentId: string }) =>
        useAgentSessionLifecycle({ ...baseParams, agentId: props.agentId }),
      { initialProps: { agentId: 'pi' } },
    );

    await act(async () => {
      await flushMicrotasks();
    });
    expect(openAgentChat).toHaveBeenCalledTimes(1); // A 在途

    act(() => {
      rerender({ agentId: 'opencode' }); // discard A(尚无 id) + 发起 B
    });
    await act(async () => {
      await flushMicrotasks();
    });
    expect(openAgentChat).toHaveBeenCalledTimes(2); // B 在途

    await act(async () => {
      fastB.resolve('sid-b');
      await flushMicrotasks();
    });
    await act(async () => {
      await flushMicrotasks();
    });
    expect(result.current.sessionIdRef.current).toBe('sid-b');

    await act(async () => {
      slowA.resolve('sid-a'); // A 迟到
      await flushMicrotasks();
    });

    expect(cancelAgentStream).toHaveBeenCalledWith('sid-a');
    expect(result.current.sessionIdRef.current).toBe('sid-b');
  });

  /**
   * 恢复（外部接管）先收掉旧会话：`agent_chat_resume` 建的是**另一条**后端会话，
   * 旧的静默会话留着只会泄漏子进程，且它的 id 再也没人持有。
   */
  it('cancels the current session when an external session is prepared', async () => {
    const { result } = renderHook(() =>
      useAgentSessionLifecycle({ ...baseParams, agentId: 'pi', initialSessionId: 'sid-old' }),
    );

    let token: SessionToken | undefined;
    act(() => {
      token = result.current.prepareExternalSession('opencode');
    });

    expect(cancelAgentStream).toHaveBeenCalledWith('sid-old');
    expect(result.current.sessionIdRef.current).toBeUndefined();
    expect(token).toEqual({ generation: 1, agentId: 'opencode' });
  });

  /**
   * **重挂载保留已有会话**：首次落定 agent 且 tab data 已带 `sessionId`（视图卸载后
   * 重挂载），此时会话还活着。既不能 cancel（那等于杀掉 agent），也不能再开一个
   *（那会顶掉原来的会话上下文）。
   */
  it('keeps an existing session on first settle instead of opening a new one', async () => {
    renderHook(() =>
      useAgentSessionLifecycle({ ...baseParams, agentId: 'pi', initialSessionId: 'sid-old' }),
    );

    await flushMicrotasks();
    expect(openAgentChat).not.toHaveBeenCalled();
    expect(cancelAgentStream).not.toHaveBeenCalled();
  });

  /** `bindSession` 一次性完成「写 ref + 写 tab data + 消费暂存事件」。 */
  it('binds through one entry point and drains buffered events', async () => {
    const flushPendingEvents = vi.fn();
    const { result } = renderHook(() =>
      useAgentSessionLifecycle({
        ...baseParams,
        agentId: 'pi',
        initialSessionId: 'sid-old',
        flushPendingEvents,
      }),
    );

    act(() => {
      expect(result.current.bindSession('sid-new', result.current.currentToken())).toBe(true);
    });

    expect(result.current.sessionIdRef.current).toBe('sid-new');
    expect(flushPendingEvents).toHaveBeenCalledWith('sid-new');
  });

  /**
   * 代号过期（例如恢复期间用户又切了 agent）→ 不写、且把刚建出来的会话交还后端。
   */
  it('rejects a stale token and cancels the session it produced', async () => {
    const { result } = renderHook(() =>
      useAgentSessionLifecycle({ ...baseParams, agentId: 'pi', initialSessionId: 'sid-old' }),
    );

    let staleToken: SessionToken | undefined;
    act(() => {
      staleToken = result.current.prepareExternalSession('opencode');
    });
    act(() => {
      // 用户改主意又切回 pi：代号换代
      result.current.discardSession();
      result.current.prepareExternalSession('pi');
    });

    act(() => {
      expect(result.current.bindSession('sid-stale', staleToken)).toBe(false);
    });

    expect(cancelAgentStream).toHaveBeenCalledWith('sid-stale');
    expect(result.current.sessionIdRef.current).toBeUndefined();
  });

  /**
   * 同一 agent 的恢复成功后，抑制标记必须被 `bindSession` 清掉。
   *
   * 目标 agent 与当前 agent 相同时，切换 effect 根本不会跑；若标记滞留，
   * **下一次**真正的 agent 切换会被静默吞掉（不 discard、不建新会话）。
   */
  it('clears the restore guard after bind so a later agent switch still works', async () => {
    const { result, rerender } = renderHook(
      (props: { agentId: string }) =>
        useAgentSessionLifecycle({
          ...baseParams,
          agentId: props.agentId,
          initialSessionId: 'sid-old',
        }),
      { initialProps: { agentId: 'pi' } },
    );

    let token: SessionToken | undefined;
    act(() => {
      token = result.current.prepareExternalSession('pi'); // 同一 agent
    });
    act(() => {
      expect(result.current.bindSession('sid-restored', token)).toBe(true);
    });

    act(() => {
      rerender({ agentId: 'opencode' });
    });

    await act(async () => {
      await flushMicrotasks();
    });
    expect(cancelAgentStream).toHaveBeenCalledWith('sid-restored');
    await act(async () => {
      await flushMicrotasks();
    });
    expect(openAgentChat).toHaveBeenCalled();
  });

  /**
   * **静默会话必须带上已选模型**。
   *
   * ACP 在 `create()` 里按 `ctx.model_id` 预切模型（那是「新会话最容易漏掉
   * 的一条路径」）。不带 `modelId` 就等于白建一个会话，随后真实 Turn 还得再切
   * 一次，中途 UI 显示与实际不一致。
   */
  it('passes the selected model into the silent session', async () => {
    renderHook(() =>
      useAgentSessionLifecycle({ ...baseParams, agentId: 'pi', modelId: 'deepseek-flash' }),
    );

    await act(async () => {
      await flushMicrotasks();
    });
    expect(openAgentChat).toHaveBeenCalledTimes(1);
    expect(vi.mocked(openAgentChat).mock.calls[0][0]).toMatchObject({
      modelId: 'deepseek-flash',
    });
  });

  /** 未选模型 → 不传 `modelId`（让 agent 用默认，而不是传 `undefined` 字符串）。 */
  it('omits modelId when no model is selected', async () => {
    renderHook(() => useAgentSessionLifecycle({ ...baseParams, agentId: 'pi' }));
    await act(async () => {
      await flushMicrotasks();
    });
    expect(openAgentChat).toHaveBeenCalledTimes(1);
    expect(vi.mocked(openAgentChat).mock.calls[0][0].modelId).toBeUndefined();
  });

  /** 静默预开与首次发送共用同一在途 Promise：只调用一次 `agent_chat_open`。 */
  it('ensureSession reuses the in-flight silent open (single-flight)', async () => {
    const slow = deferred<string>();
    vi.mocked(openAgentChat).mockImplementationOnce(() => slow.promise);
    const { result } = renderHook(() => useAgentSessionLifecycle({ ...baseParams, agentId: 'pi' }));

    await act(async () => {
      await flushMicrotasks();
    });
    expect(openAgentChat).toHaveBeenCalledTimes(1);
    let first!: Promise<string>;
    let second!: Promise<string>;
    act(() => {
      first = result.current.ensureSession();
      second = result.current.ensureSession();
    });
    expect(second).toBe(first);

    await act(async () => {
      slow.resolve('sid-silent');
      await flushMicrotasks();
    });
    await expect(first).resolves.toBe('sid-silent');
    expect(openAgentChat).toHaveBeenCalledTimes(1);
    expect(result.current.sessionIdRef.current).toBe('sid-silent');
  });

  /** 迟到的静默结果不得覆盖已绑定的外部会话，且必须被取消（不泄漏进程）。 */
  it('rejects and cancels a late silent open after an external restore binds', async () => {
    const slow = deferred<string>();
    vi.mocked(openAgentChat).mockImplementationOnce(() => slow.promise);
    const { result } = renderHook(() => useAgentSessionLifecycle({ ...baseParams, agentId: 'pi' }));

    await act(async () => {
      await flushMicrotasks();
    });
    expect(openAgentChat).toHaveBeenCalledTimes(1);
    let token: SessionToken | undefined;
    act(() => {
      token = result.current.prepareExternalSession('pi');
    });
    act(() => {
      expect(result.current.bindSession('sid-restore', token as SessionToken)).toBe(true);
    });

    await act(async () => {
      slow.resolve('sid-late');
      await flushMicrotasks();
    });

    expect(cancelAgentStream).toHaveBeenCalledWith('sid-late');
    expect(result.current.sessionIdRef.current).toBe('sid-restore');
  });

  /** 静默会话失败只记日志，不打断用户（真正的错误留给发消息那一轮）。 */
  it('swallows silent-session failures', async () => {
    vi.mocked(openAgentChat).mockRejectedValueOnce(new Error('boom'));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    renderHook(() => useAgentSessionLifecycle({ ...baseParams, agentId: 'pi' }));

    await act(async () => {
      await flushMicrotasks();
    });
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });
});
