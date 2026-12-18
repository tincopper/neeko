import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { deferred, flushMicrotasks } from '@/testing/async';

vi.mock('../../api/agentChatApi', () => ({
  cancelAgentStream: vi.fn(() => Promise.resolve()),
}));

import { cancelAgentStream } from '../../api/agentChatApi';
import {
  StaleSessionError,
  useSessionAcquisition,
  type SessionToken,
} from '../useSessionAcquisition';

/**
 * 会话身份底座的行为钉子：单飞获取 + 世代 CAS 提交 + 过期回收。
 *
 * 真机缺陷（2026-12-18）：静默预开与待发 prompt 各自创建一条后端会话，后返回者
 * 覆盖绑定 —— 真实会话在后台跑、事件被过滤、streaming 被清、队列永挂。
 */
function setup(initialSessionId?: string) {
  return renderHook(() =>
    useSessionAcquisition({
      tabKey: 'tab-key',
      tabId: 'tab-1',
      initialSessionId,
    }),
  );
}

describe('useSessionAcquisition', () => {
  beforeEach(() => {
    vi.mocked(cancelAgentStream).mockReset();
    vi.mocked(cancelAgentStream).mockImplementation(() => Promise.resolve());
  });

  it('ensureSession 单飞：并发调用只 open 一次，两个调用得到同一个 Promise / sid', async () => {
    const pending = deferred<string>();
    const open = vi.fn(() => pending.promise);
    const { result } = setup();

    act(() => {
      result.current.setAgent('pi');
    });
    let first!: Promise<string>;
    let second!: Promise<string>;
    act(() => {
      first = result.current.ensureSession(open);
      second = result.current.ensureSession(open);
    });

    expect(open).toHaveBeenCalledTimes(1);
    expect(first).toBe(second);

    await act(async () => {
      pending.resolve('sid-1');
      await flushMicrotasks();
    });
    await expect(first).resolves.toBe('sid-1');
    expect(result.current.sessionIdRef.current).toBe('sid-1');
  });

  it('已绑定后 ensureSession 直接返回当前 sid，不再发起 open', async () => {
    const { result } = setup();
    const open = vi.fn(() => Promise.resolve('sid-1'));

    act(() => {
      result.current.setAgent('pi');
    });
    await act(async () => {
      await result.current.ensureSession(open);
    });
    const openAgain = vi.fn(() => Promise.resolve('sid-2'));
    await act(async () => {
      await expect(result.current.ensureSession(openAgain)).resolves.toBe('sid-1');
    });
    expect(openAgain).not.toHaveBeenCalled();
  });

  it('提交成功推进世代：旧 token 失效并被拒绝（同时取消其 sid）', async () => {
    const { result } = setup();

    act(() => {
      result.current.setAgent('pi');
    });
    const token = result.current.currentToken();
    act(() => {
      expect(result.current.bindSession('sid-1', token)).toBe(true);
    });
    expect(result.current.sessionIdRef.current).toBe('sid-1');
    expect(result.current.currentToken().generation).toBeGreaterThan(token.generation);

    act(() => {
      expect(result.current.bindSession('sid-old', token)).toBe(false);
    });
    expect(cancelAgentStream).toHaveBeenCalledWith('sid-old');
    expect(result.current.sessionIdRef.current).toBe('sid-1');
  });

  it('open 在途期间作废：迟到结果被拒、取消后端会话、ref 保持空', async () => {
    const pending = deferred<string>();
    const open = vi.fn(() => pending.promise);
    const { result } = setup();

    act(() => {
      result.current.setAgent('pi');
    });
    let request!: Promise<string>;
    act(() => {
      request = result.current.ensureSession(open);
    });
    const outcome = request.catch((err: unknown) => err);

    act(() => {
      result.current.discardSession();
    });

    await act(async () => {
      pending.resolve('sid-late');
      await flushMicrotasks();
    });

    await expect(outcome).resolves.toBeInstanceOf(StaleSessionError);
    expect(cancelAgentStream).toHaveBeenCalledWith('sid-late');
    expect(result.current.sessionIdRef.current).toBeUndefined();
  });

  it('prepareExternalSession 收掉旧会话、换代到 1，并设目标 agent 基线', () => {
    const { result } = setup('sid-old');
    let token: SessionToken | undefined;
    act(() => {
      token = result.current.prepareExternalSession('opencode');
    });

    expect(token).toEqual({ generation: 1, agentId: 'opencode' });
    expect(cancelAgentStream).toHaveBeenCalledWith('sid-old');
    expect(result.current.sessionIdRef.current).toBeUndefined();
  });

  it('在途静默获取晚于另一条提交返回：被拒并取消，当前绑定保持另一条', async () => {
    const pending = deferred<string>();
    const open = vi.fn(() => pending.promise);
    const { result } = setup();

    act(() => {
      result.current.setAgent('pi');
    });
    let request!: Promise<string>;
    act(() => {
      request = result.current.ensureSession(open);
    });
    const outcome = request.catch((err: unknown) => err);

    let ext!: SessionToken;
    act(() => {
      ext = result.current.prepareExternalSession('pi');
    });
    act(() => {
      expect(result.current.bindSession('sid-restore', ext)).toBe(true);
    });

    await act(async () => {
      pending.resolve('sid-late');
      await flushMicrotasks();
    });

    await expect(outcome).resolves.toBeInstanceOf(StaleSessionError);
    expect(cancelAgentStream).toHaveBeenCalledWith('sid-late');
    expect(result.current.sessionIdRef.current).toBe('sid-restore');
  });

  it('成功提交时消费暂存事件（flushPendingEvents(sid)）', async () => {
    const flush = vi.fn();
    const { result } = renderHook(() =>
      useSessionAcquisition({
        tabKey: 'tab-key',
        tabId: 'tab-1',
        initialSessionId: undefined,
        flushPendingEvents: flush,
      }),
    );
    act(() => {
      result.current.setAgent('pi');
    });
    await act(async () => {
      await result.current.ensureSession(() => Promise.resolve('sid-1'));
    });
    expect(flush).toHaveBeenCalledWith('sid-1');
  });
});
