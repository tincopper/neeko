// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createTerminalWritePipeline, TERMINAL_WRITE_STALL_MS } from '../terminalWritePipeline';

function makeTerm() {
  const pending: Array<{ data: Uint8Array; cb: (() => void) | undefined }> = [];
  return {
    pending,
    term: {
      write: vi.fn((data: Uint8Array, cb?: () => void) => {
        pending.push({ data, cb });
      }),
    } as never,
  };
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('terminalWritePipeline（T8 串行切片让出）', () => {
  it('大 chunk 按 64KB 切片且同一时刻只向 xterm 下发一片；回调后宏任务让出再发下一片', () => {
    const { term, pending } = makeTerm();
    const onDigested = vi.fn();
    const pipeline = createTerminalWritePipeline({
      term,
      onDigested,
      onStalled: vi.fn(),
    });
    const big = new Uint8Array(64 * 1024 * 2 + 10).fill(65);
    pipeline.write(big.buffer);
    expect((term as unknown as { write: ReturnType<typeof vi.fn> }).write).toHaveBeenCalledTimes(1);
    expect(pending[0]?.data.length).toBe(64 * 1024);
    expect(pipeline.pendingWrites()).toBe(3);

    // 第一片回调：计数减少，但下一片要等宏任务让出
    pending[0]?.cb?.();
    expect(onDigested).toHaveBeenCalledTimes(1);
    expect((term as unknown as { write: ReturnType<typeof vi.fn> }).write).toHaveBeenCalledTimes(1);
    expect(pipeline.pendingWrites()).toBe(2);

    vi.advanceTimersByTime(0);
    expect((term as unknown as { write: ReturnType<typeof vi.fn> }).write).toHaveBeenCalledTimes(2);
    expect(pending[1]?.data.length).toBe(64 * 1024);

    pending[1]?.cb?.();
    vi.advanceTimersByTime(0);
    expect((term as unknown as { write: ReturnType<typeof vi.fn> }).write).toHaveBeenCalledTimes(3);
    expect(pending[2]?.data.length).toBe(10);
    pending[2]?.cb?.();
    expect(pipeline.pendingWrites()).toBe(0);
    expect(onDigested).toHaveBeenCalledTimes(3);
  });

  it('dispose 清 stall 定时器但队列/流水线仍可继续工作（跨 tab 复用）', () => {
    const { term, pending } = makeTerm();
    const onStalled = vi.fn();
    const pipeline = createTerminalWritePipeline({
      term,
      onDigested: vi.fn(),
      onStalled,
    });
    pipeline.write(new Uint8Array([1, 2]).buffer);
    pipeline.dispose();
    vi.advanceTimersByTime(20_000);
    expect(onStalled).not.toHaveBeenCalled();

    // 复用后 write 仍工作并重新武装哨兵
    pending[0]?.cb?.();
    pipeline.write(new Uint8Array([3, 4]).buffer);
    expect((term as unknown as { write: ReturnType<typeof vi.fn> }).write).toHaveBeenCalledTimes(2);
    pending[1]?.cb?.();
  });
});

/**
 * **stall 判定要两个连续窗口。**
 *
 * xterm 的 `write()` 先挂一个 0ms 定时器才开始解析，单片解析超过 12ms 还会再切片；主线程
 * 长阻塞 / 系统睡眠之后，过期定时器按**到期时间**出队 —— 切片续体晚于 12s 哨兵到期，哨兵
 * 先触发。单窗口判定会把「刚睡醒」当成「渲染流水线卡死」。
 *
 * 不变式：一个窗口到期只是起疑并重臂；要第二个窗口内仍无回调才上报。真卡死只是晚 12s
 * 被发现，误报则完全消失。
 */
describe('terminalWritePipeline（stall 两窗口判定）', () => {
  it('第一个窗口到期只是起疑；第二个窗口仍无回调才上报', () => {
    const { term, pending } = makeTerm();
    const onStalled = vi.fn();
    const pipeline = createTerminalWritePipeline({ term, onDigested: vi.fn(), onStalled });
    pipeline.write(new Uint8Array([1]).buffer);
    expect(pending).toHaveLength(1);

    vi.advanceTimersByTime(TERMINAL_WRITE_STALL_MS);
    expect(onStalled).not.toHaveBeenCalled();

    vi.advanceTimersByTime(TERMINAL_WRITE_STALL_MS - 1);
    expect(onStalled).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(onStalled).toHaveBeenCalledTimes(1);
  });

  // 覆盖面如实注明：假时钟无法表达「阻塞期间事件循环不转」（`advanceTimersByTime` 会让
  // 定时器沿模拟时间逐个触发，那等价于循环一直在转 —— 本就是真卡死）。真实世界是恢复的
  // 那一刻第一个窗口才到期并重臂，续体拿到完整的第二个窗口。这里钉住它的后半段。
  it('起疑之后回调才到（长阻塞恢复时过期定时器的出队顺序）⇒ 不上报', () => {
    const { term, pending } = makeTerm();
    const onStalled = vi.fn();
    const pipeline = createTerminalWritePipeline({ term, onDigested: vi.fn(), onStalled });
    pipeline.write(new Uint8Array([1]).buffer);

    // 窗口到期（起疑）发生在解析续体之前 —— 单窗口判定在这里就上报了
    vi.advanceTimersByTime(TERMINAL_WRITE_STALL_MS);
    pending[0]?.cb?.();

    vi.advanceTimersByTime(10 * TERMINAL_WRITE_STALL_MS);
    expect(onStalled).not.toHaveBeenCalled();
  });

  it('回调到达即清除嫌疑：下一片重新从第一个窗口算起', () => {
    const { term, pending } = makeTerm();
    const onStalled = vi.fn();
    const pipeline = createTerminalWritePipeline({ term, onDigested: vi.fn(), onStalled });
    pipeline.write(new Uint8Array([1]).buffer);
    vi.advanceTimersByTime(TERMINAL_WRITE_STALL_MS); // 起疑
    pending[0]?.cb?.();

    pipeline.write(new Uint8Array([2]).buffer);
    vi.advanceTimersByTime(TERMINAL_WRITE_STALL_MS);
    expect(onStalled).not.toHaveBeenCalled();
    vi.advanceTimersByTime(TERMINAL_WRITE_STALL_MS);
    expect(onStalled).toHaveBeenCalledTimes(1);
  });

  it('dispose 清掉嫌疑：之后重新武装仍要两个完整窗口', () => {
    const { term, pending } = makeTerm();
    const onStalled = vi.fn();
    const pipeline = createTerminalWritePipeline({ term, onDigested: vi.fn(), onStalled });
    pipeline.write(new Uint8Array([1]).buffer);
    vi.advanceTimersByTime(TERMINAL_WRITE_STALL_MS); // 起疑
    pipeline.dispose();
    pending[0]?.cb?.();

    pipeline.write(new Uint8Array([2]).buffer);
    vi.advanceTimersByTime(TERMINAL_WRITE_STALL_MS);
    expect(onStalled).not.toHaveBeenCalled();
    vi.advanceTimersByTime(TERMINAL_WRITE_STALL_MS);
    expect(onStalled).toHaveBeenCalledTimes(1);
  });

  it('已上报且仍卡住：按同一节奏继续上报，直到流水线被销毁', () => {
    const { term } = makeTerm();
    const onStalled = vi.fn();
    const pipeline = createTerminalWritePipeline({ term, onDigested: vi.fn(), onStalled });
    pipeline.write(new Uint8Array([1]).buffer);

    vi.advanceTimersByTime(2 * TERMINAL_WRITE_STALL_MS);
    expect(onStalled).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(2 * TERMINAL_WRITE_STALL_MS);
    expect(onStalled).toHaveBeenCalledTimes(2);

    pipeline.dispose();
    vi.advanceTimersByTime(10 * TERMINAL_WRITE_STALL_MS);
    expect(onStalled).toHaveBeenCalledTimes(2);
  });
});
