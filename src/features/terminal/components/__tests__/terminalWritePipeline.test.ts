// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createTerminalWritePipeline } from '../terminalWritePipeline';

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
