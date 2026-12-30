// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { GIT_STATUS_SNAPSHOT_EVENT } from '@/shared/events';
import type { GitStatusSnapshot } from '@/shared/types';

const listeners = new Map<string, Set<(event: { payload: GitStatusSnapshot }) => void>>();
const unlistenFns: Array<() => void> = [];
const listenMock = vi.fn(
  (eventName: string, cb: (event: { payload: GitStatusSnapshot }) => void) => {
    let set = listeners.get(eventName);
    if (!set) {
      set = new Set();
      listeners.set(eventName, set);
    }
    set.add(cb);
    const un = vi.fn(() => {
      set!.delete(cb);
    });
    unlistenFns.push(un);
    return Promise.resolve(un);
  },
);

vi.mock('@tauri-apps/api/event', () => ({
  listen: (...args: unknown[]) =>
    listenMock(...(args as [string, (event: { payload: GitStatusSnapshot }) => void])),
}));

import {
  __resetGitStatusSnapshotBusForTest,
  subscribeGitStatusSnapshot,
} from '../gitStatusSnapshotBus';

function emit(snapshot: GitStatusSnapshot): void {
  for (const cb of listeners.get(GIT_STATUS_SNAPSHOT_EVENT) ?? []) cb({ payload: snapshot });
}

beforeEach(() => {
  __resetGitStatusSnapshotBusForTest();
  listeners.clear();
  unlistenFns.length = 0;
  listenMock.mockClear();
});

describe('gitStatusSnapshotBus（T6 R3 单监听）', () => {
  it('多个订阅者共享 1 个 listen，payload fan-out 到每个 handler', async () => {
    const a = vi.fn();
    const b = vi.fn();
    const c = vi.fn();
    const d = vi.fn();
    const unsubs = [a, b, c, d].map((h) => subscribeGitStatusSnapshot(h));
    await Promise.resolve();
    expect(listenMock).toHaveBeenCalledTimes(1);
    expect(listenMock.mock.calls[0]?.[0]).toBe(GIT_STATUS_SNAPSHOT_EVENT);
    expect(listeners.get(GIT_STATUS_SNAPSHOT_EVENT)?.size).toBe(1);

    const snap = { workspace_key: 'k1', version: 1 } as GitStatusSnapshot;
    emit(snap);
    expect(a).toHaveBeenCalledWith(snap);
    expect(b).toHaveBeenCalledWith(snap);
    expect(c).toHaveBeenCalledWith(snap);
    expect(d).toHaveBeenCalledWith(snap);

    unsubs.forEach((u) => u());
  });

  it('最后一个退订者 unlisten；再次订阅重新注册', async () => {
    const a = vi.fn();
    const b = vi.fn();
    const unA = subscribeGitStatusSnapshot(a);
    const unB = subscribeGitStatusSnapshot(b);
    await Promise.resolve();
    unA();
    expect(unlistenFns[0]).not.toHaveBeenCalled();
    unB();
    expect(unlistenFns[0]).toHaveBeenCalledTimes(1);
    expect(listeners.get(GIT_STATUS_SNAPSHOT_EVENT)?.size).toBe(0);

    const c = vi.fn();
    const unC = subscribeGitStatusSnapshot(c);
    await Promise.resolve();
    expect(listenMock).toHaveBeenCalledTimes(2);
    unC();
  });

  it('listen 在途期间全部退订 → 解析后立即 unlisten', async () => {
    const a = vi.fn();
    const un = subscribeGitStatusSnapshot(a);
    un();
    await Promise.resolve();
    await Promise.resolve();
    expect(unlistenFns[0]).toHaveBeenCalledTimes(1);
  });

  it('退订后不再收到事件', async () => {
    const a = vi.fn();
    const b = vi.fn();
    const unA = subscribeGitStatusSnapshot(a);
    subscribeGitStatusSnapshot(b);
    await Promise.resolve();
    unA();
    emit({ workspace_key: 'k1', version: 2 } as GitStatusSnapshot);
    expect(a).not.toHaveBeenCalled();
    expect(b).toHaveBeenCalledTimes(1);
  });

  it('单个 handler 抛错只隔离自己，其余仍收到分发', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const bad = vi.fn(() => {
      throw new Error('consumer boom');
    });
    const good = vi.fn();
    const unBad = subscribeGitStatusSnapshot(bad);
    const unGood = subscribeGitStatusSnapshot(good);
    await Promise.resolve();

    const snap = { workspace_key: 'k1', version: 3 } as GitStatusSnapshot;
    expect(() => emit(snap)).not.toThrow();
    expect(bad).toHaveBeenCalledWith(snap);
    expect(good).toHaveBeenCalledWith(snap);
    unBad();
    unGood();
    errorSpy.mockRestore();
  });

  it('listen 失败后延迟重试并恢复分发', async () => {
    vi.useFakeTimers();
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    listenMock.mockRejectedValueOnce(new Error('runtime not ready'));
    const h = vi.fn();
    const un = subscribeGitStatusSnapshot(h);
    await vi.advanceTimersByTimeAsync(0);
    expect(listenMock).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(1000);
    await Promise.resolve();
    expect(listenMock).toHaveBeenCalledTimes(2);

    emit({ workspace_key: 'k1', version: 4 } as GitStatusSnapshot);
    expect(h).toHaveBeenCalledTimes(1);
    un();
    errorSpy.mockRestore();
    vi.useRealTimers();
  });
});
