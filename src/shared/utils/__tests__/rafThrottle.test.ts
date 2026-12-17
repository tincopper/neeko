import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createRafThrottle } from '../rafThrottle';

let callbacks: Map<number, FrameRequestCallback>;
let nextId: number;
let cancelled: number[];

beforeEach(() => {
  callbacks = new Map();
  nextId = 1;
  cancelled = [];
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
    const id = nextId++;
    callbacks.set(id, cb);
    return id;
  });
  vi.stubGlobal('cancelAnimationFrame', (id: number) => {
    cancelled.push(id);
    callbacks.delete(id);
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function flushRaf(): void {
  const entries = [...callbacks.entries()];
  callbacks.clear();
  for (const [, cb] of entries) cb(0);
}

describe('rafThrottle（T7 拖拽 rAF 合帧）', () => {
  it('同一帧内多次 schedule 只执行一次且取最新值', () => {
    const fn = vi.fn();
    const throttle = createRafThrottle<number>(fn);
    throttle.schedule(1);
    throttle.schedule(2);
    throttle.schedule(3);
    expect(fn).not.toHaveBeenCalled();
    expect(callbacks.size).toBe(1);
    flushRaf();
    expect(fn).toHaveBeenCalledTimes(1);
    expect(fn).toHaveBeenCalledWith(3);
  });

  it('flush 立即落最新值并取消挂起帧', () => {
    const fn = vi.fn();
    const throttle = createRafThrottle<number>(fn);
    throttle.schedule(5);
    throttle.flush();
    expect(fn).toHaveBeenCalledWith(5);
    expect(cancelled).toHaveLength(1);
    flushRaf();
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('cancel 丢弃待执行值', () => {
    const fn = vi.fn();
    const throttle = createRafThrottle<number>(fn);
    throttle.schedule(7);
    throttle.cancel();
    flushRaf();
    expect(fn).not.toHaveBeenCalled();
  });
});
