// @vitest-environment jsdom
import { fireEvent, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useChatAutoFollow } from '../useChatAutoFollow';

/**
 * 自动跟随滚动的判据（2026-12-14 实测回归）。
 *
 * 现场症状：运行期间流式输出不断增长，滚动条却停在原处，必须手动拖到底。
 * 根因是跟随信号取 `messages.length` —— 流式文本是**追加进同一条消息**，条数不变。
 * 因此这里钉住三件事：
 *
 * 1. 信号增长（同一条消息变长）也跟随；
 * 2. 用户上滚离开底部后**不再**拽回（读历史不被抢滚动）；
 * 3. 一帧最多滚一次（delta 高频，逐批滚动会互相打断）。
 */

/** 最小可测的滚动容器替身：`scrollHeight` 由测试设定，`scrollTop` 可写。 */
function makeScroller(options: { scrollHeight: number; clientHeight: number; scrollTop?: number }) {
  const el = document.createElement('div');
  Object.defineProperty(el, 'scrollHeight', {
    value: options.scrollHeight,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(el, 'clientHeight', { value: options.clientHeight, configurable: true });
  el.scrollTop = options.scrollTop ?? options.scrollHeight - options.clientHeight;
  return el;
}

/**
 * 探针：记录对 `scrollTop` 的写入次数，同时保持「贴底」读数。
 * 直接读回 `scrollTop` 无法区分「实现滚了」与「本来就在底部」。
 */
function spyScrollTop(scroller: HTMLDivElement) {
  const writes: number[] = [];
  let value = scroller.scrollTop;
  Object.defineProperty(scroller, 'scrollTop', {
    get: () => value,
    set: (next: number) => {
      writes.push(next);
      value = next;
    },
    configurable: true,
  });
  return writes;
}

/** 手动驱动 rAF（不依赖真实帧时序）。 */
let rafQueue: Array<() => void> = [];
function flushFrames() {
  const queued = rafQueue;
  rafQueue = [];
  for (const cb of queued) cb();
}

/** ResizeObserver 替身：用例手动触发回调，模拟「内容长高但文本信号未变」。 */
let resizeCallbacks: Array<() => void> = [];
class ResizeObserverStub {
  private cb: () => void;
  constructor(cb: () => void) {
    this.cb = cb;
    resizeCallbacks.push(cb);
  }
  observe() {}
  unobserve() {}
  disconnect() {}
}

beforeEach(() => {
  rafQueue = [];
  resizeCallbacks = [];
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
    rafQueue.push(() => cb(0));
    return rafQueue.length;
  });
  vi.stubGlobal('cancelAnimationFrame', (id: number) => {
    rafQueue = rafQueue.filter((_, index) => index + 1 !== id);
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function mount(scroller: HTMLDivElement, initialSignal = 10, initialStreaming = false) {
  return renderHook(
    (props: { signal: number; streaming: boolean }) => {
      const result = useChatAutoFollow(props.signal, props.streaming);
      // 生产里 ref 由 JSX 挂载；这里直接绑定容器替身。
      (result.chatScrollRef as { current: HTMLDivElement | null }).current = scroller;
      return result;
    },
    { initialProps: { signal: initialSignal, streaming: initialStreaming } },
  );
}

describe('useChatAutoFollow', () => {
  it('同一条消息变长（条数不变）也跟随到底部', () => {
    const scroller = makeScroller({ scrollHeight: 1000, clientHeight: 400 });
    const writes = spyScrollTop(scroller);
    const { rerender } = mount(scroller, 10);
    flushFrames();
    expect(writes).toHaveLength(0);

    // 流式增量：信号从 10 → 240（仍是同一条消息，条数没变）
    rerender({ signal: 240, streaming: true });
    flushFrames();

    expect(writes).toEqual([1000]);
  });

  it('用户上滚离开底部后不再自动拽回', () => {
    const scroller = makeScroller({ scrollHeight: 1000, clientHeight: 400 });
    // 用户手动滚到中间（距底部远超阈值）
    scroller.scrollTop = 100;
    const writes = spyScrollTop(scroller);
    const { rerender } = mount(scroller, 10);
    flushFrames();
    writes.length = 0;

    rerender({ signal: 300, streaming: true });
    flushFrames();

    expect(writes).toHaveLength(0);
    expect(scroller.scrollTop).toBe(100);
  });

  it('信号未增长时不产生滚动', () => {
    const scroller = makeScroller({ scrollHeight: 1000, clientHeight: 400 });
    const writes = spyScrollTop(scroller);
    const { rerender } = mount(scroller, 100);
    flushFrames();
    writes.length = 0;

    rerender({ signal: 100, streaming: false });
    flushFrames();

    expect(writes).toHaveLength(0);
  });

  it('同一帧内的多次增量只滚一次（rAF 合并）', () => {
    const scroller = makeScroller({ scrollHeight: 1000, clientHeight: 400 });
    const writes = spyScrollTop(scroller);

    const { rerender } = mount(scroller, 10);
    flushFrames();
    writes.length = 0;

    rerender({ signal: 20, streaming: true });
    rerender({ signal: 30, streaming: true });
    rerender({ signal: 40, streaming: true });
    flushFrames();

    expect(writes).toHaveLength(1);
  });

  it('运行中指示器出现（信号未变）也跟随一次', () => {
    const scroller = makeScroller({ scrollHeight: 1000, clientHeight: 400 });
    const writes = spyScrollTop(scroller);
    const { rerender } = mount(scroller, 10, false);
    flushFrames();

    rerender({ signal: 10, streaming: true });
    flushFrames();

    expect(writes).toEqual([1000]);
  });

  it('卸载时取消未执行的帧回调', () => {
    const scroller = makeScroller({ scrollHeight: 1000, clientHeight: 400 });
    const writes = spyScrollTop(scroller);

    const { rerender, unmount } = mount(scroller, 10);
    flushFrames();
    writes.length = 0;

    rerender({ signal: 50, streaming: true });
    unmount();
    flushFrames();

    expect(writes).toHaveLength(0);
  });

  it('内容一次长过阈值（新消息/大段文本）时仍跟随', () => {
    const scroller = makeScroller({ scrollHeight: 1000, clientHeight: 400 });
    const writes = spyScrollTop(scroller);
    const { rerender } = mount(scroller, 10);
    flushFrames();
    writes.length = 0;

    // 一次提交长高 400px（远超 24px 贴底阈值）：若按「增长后的距离」判贴底，
    // 会被误判成用户已离开底部而永久停止跟随。
    (scroller as unknown as { scrollHeight: number }).scrollHeight = 1400;
    rerender({ signal: 500, streaming: true });
    flushFrames();

    expect(writes).toEqual([1400]);
  });

  it('用户上滚（scroll 事件）后停止跟随，滚回底部后恢复跟随', () => {
    const scroller = makeScroller({ scrollHeight: 1000, clientHeight: 400 });
    const writes = spyScrollTop(scroller);
    const { rerender } = mount(scroller, 10);
    flushFrames();

    // 用户手动上滚离开底部
    scroller.scrollTop = 200;
    fireEvent.scroll(scroller);
    writes.length = 0;

    rerender({ signal: 300, streaming: true });
    flushFrames();
    expect(writes).toHaveLength(0);

    // 用户滚回底部 → 恢复自动跟随
    scroller.scrollTop = 600;
    fireEvent.scroll(scroller);
    writes.length = 0;

    rerender({ signal: 600, streaming: true });
    flushFrames();
    expect(writes).toEqual([1000]);
  });

  it('内容长高但文本信号未变（工具输出增长）也跟随', () => {
    vi.stubGlobal('ResizeObserver', ResizeObserverStub);
    const scroller = makeScroller({ scrollHeight: 1000, clientHeight: 400 });
    scroller.appendChild(document.createElement('div'));
    const writes = spyScrollTop(scroller);
    mount(scroller, 10);
    flushFrames();
    writes.length = 0;

    (scroller as unknown as { scrollHeight: number }).scrollHeight = 1300;
    for (const cb of resizeCallbacks) cb();
    flushFrames();

    expect(writes).toEqual([1300]);
  });
});
