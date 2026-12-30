// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { DrainSchedulerDeps } from '@/shared/utils/drainLoop';
import { MAX_IN_FLIGHT_WRITES } from '@/shared/utils/drainLoop';

import {
  DRAIN_RETRY_MIN_MS,
  __eligibleTerminalDrainIdsForTest,
  __resetTerminalDrainMultiplexForTest,
  registerTerminalDrainConsumer,
} from '../terminalDrainMultiplex';

const api = vi.hoisted(() => ({
  drainTerminalWaitMulti: vi.fn(),
  wakeTerminalDrainMultiplex: vi.fn(),
}));

vi.mock('../terminalApi', () => ({
  drainTerminalWaitMulti: api.drainTerminalWaitMulti,
  wakeTerminalDrainMultiplex: api.wakeTerminalDrainMultiplex,
}));

interface PendingWait {
  ids: string[];
  /** 请求里带后台（隐藏）标记的会话，顺序同后端收到的 `backgroundIds`。 */
  backgroundIds: string[];
  resolve: (buf: ArrayBuffer) => void;
}

let waits: PendingWait[] = [];

function setupWaits(): void {
  api.drainTerminalWaitMulti.mockImplementation(
    (ids: string[], backgroundIds: string[]) =>
      new Promise<ArrayBuffer>((resolve) => {
        waits.push({ ids: [...ids], backgroundIds: [...backgroundIds], resolve });
      }),
  );
  api.wakeTerminalDrainMultiplex.mockResolvedValue(undefined);
}

async function flush(): Promise<void> {
  for (let i = 0; i < 10; i += 1) await Promise.resolve();
}

function encodeFrames(
  frames: Array<{ id: string; data?: Uint8Array; closed?: boolean }>,
): ArrayBuffer {
  const out: number[] = [];
  const pushU32 = (v: number) =>
    out.push(v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff);
  for (const frame of frames) {
    const idBytes = new TextEncoder().encode(frame.id);
    pushU32(idBytes.length);
    out.push(...idBytes);
    if (frame.closed) {
      pushU32(0xffffffff);
    } else {
      const data = frame.data ?? new Uint8Array(0);
      pushU32(data.length);
      out.push(...data);
    }
  }
  return Uint8Array.from(out).buffer;
}

function deps(
  sessionId: string,
  write: (chunk: ArrayBuffer) => void,
  pending = { value: 0 },
): DrainSchedulerDeps {
  return {
    sessionId,
    drain: vi.fn().mockResolvedValue(new ArrayBuffer(0)),
    write,
    pendingWrites: () => pending.value,
  };
}

function textOf(buffer: ArrayBuffer): string {
  return new TextDecoder().decode(new Uint8Array(buffer));
}

function bytes(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

beforeEach(() => {
  __resetTerminalDrainMultiplexForTest();
  waits = [];
  api.drainTerminalWaitMulti.mockReset();
  api.wakeTerminalDrainMultiplex.mockReset();
  setupWaits();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('terminalDrainMultiplex（T8 N 会话 → 1 条 long-poll）', () => {
  it('多个会话共享 1 条请求：新会话注册触发 wake，重启后请求集合包含全部会话并按帧分发', async () => {
    const w1 = vi.fn();
    const w2 = vi.fn();
    const h1 = registerTerminalDrainConsumer('s1', deps('s1', w1));
    await flush();
    expect(waits).toHaveLength(1);
    expect(waits[0]?.ids).toEqual(['s1']);
    expect(waits[0]?.backgroundIds).toEqual([]);

    const h2 = registerTerminalDrainConsumer('s2', deps('s2', w2));
    await flush();
    expect(api.wakeTerminalDrainMultiplex).toHaveBeenCalled();
    // 旧挂起请求被 wake 立即返回空 → 循环以最新集合并发下一轮
    waits[0]?.resolve(new ArrayBuffer(0));
    await flush();
    expect(waits).toHaveLength(2);
    expect(waits[1]?.ids.slice().sort()).toEqual(['s1', 's2']);

    waits[1]?.resolve(
      encodeFrames([
        { id: 's1', data: bytes('aa') },
        { id: 's2', data: bytes('bb') },
      ]),
    );
    await flush();
    expect(w1).toHaveBeenCalledTimes(1);
    expect(textOf(w1.mock.calls[0]![0] as ArrayBuffer)).toBe('aa');
    expect(w2).toHaveBeenCalledTimes(1);
    expect(textOf(w2.mock.calls[0]![0] as ArrayBuffer)).toBe('bb');
    // 继续下一轮唯一挂起请求
    expect(waits).toHaveLength(3);
    h1.dispose();
    h2.dispose();
  });

  it('closed 帧标记关闭并从后续请求剔除（其余会话继续）', async () => {
    const h1 = registerTerminalDrainConsumer('s1', deps('s1', vi.fn()));
    const h2 = registerTerminalDrainConsumer('s2', deps('s2', vi.fn()));
    await flush();
    waits[0]?.resolve(encodeFrames([{ id: 's1', closed: true }]));
    await flush();
    expect(waits).toHaveLength(2);
    expect(waits[1]?.ids).toEqual(['s2']);
    expect(__eligibleTerminalDrainIdsForTest()).toEqual(['s2']);
    h1.dispose();
    h2.dispose();
  });

  it('背压门闸：pendingWrites 达上限剔除该会话，onWriteDigested 后恢复', async () => {
    const w1 = vi.fn();
    const pending = { value: 0 };
    const h1 = registerTerminalDrainConsumer('s1', deps('s1', w1, pending));
    await flush();
    expect(waits).toHaveLength(1);
    waits[0]?.resolve(new ArrayBuffer(0));
    await flush();
    expect(waits).toHaveLength(2);

    pending.value = MAX_IN_FLIGHT_WRITES;
    waits[1]?.resolve(encodeFrames([{ id: 's1', data: new Uint8Array([1]) }]));
    await flush();
    // 数据仍分发给该会话一次，但循环因背压退出，不再发起请求
    expect(w1).toHaveBeenCalledTimes(1);
    expect(waits).toHaveLength(2);

    pending.value = 0;
    h1.onWriteDigested();
    await flush();
    expect(waits).toHaveLength(3);
    expect(waits[2]?.ids).toEqual(['s1']);
    h1.dispose();
  });

  it('挂起期间新增会话 → wake 并以新请求集合重启', async () => {
    const h1 = registerTerminalDrainConsumer('s1', deps('s1', vi.fn()));
    await flush();
    expect(waits).toHaveLength(1);
    const h2 = registerTerminalDrainConsumer('s2', deps('s2', vi.fn()));
    await flush();
    expect(api.wakeTerminalDrainMultiplex).toHaveBeenCalled();
    waits[0]?.resolve(new ArrayBuffer(0));
    await flush();
    expect(waits).toHaveLength(2);
    expect(waits[1]?.ids.sort()).toEqual(['s1', 's2']);
    h1.dispose();
    h2.dispose();
  });

  it('在途集合已包含该会话时 onWriteDigested 不再发 wake（防每片 write 一次 IPC）', async () => {
    const h1 = registerTerminalDrainConsumer('s1', deps('s1', vi.fn()));
    await flush();
    expect(waits).toHaveLength(1);
    expect(waits[0]?.ids).toEqual(['s1']);
    api.wakeTerminalDrainMultiplex.mockClear();

    h1.onWriteDigested();
    h1.onWriteDigested();
    await flush();
    expect(api.wakeTerminalDrainMultiplex).not.toHaveBeenCalled();
    expect(waits).toHaveLength(1);
    h1.dispose();
  });

  it('背压剔除的会话在 digest 解除后经 wake 重入请求集', async () => {
    const pending = { value: MAX_IN_FLIGHT_WRITES };
    const h1 = registerTerminalDrainConsumer('s1', deps('s1', vi.fn(), pending));
    const h2 = registerTerminalDrainConsumer('s2', deps('s2', vi.fn()));
    await flush();
    expect(waits).toHaveLength(1);
    expect(waits[0]?.ids).toEqual(['s2']);
    api.wakeTerminalDrainMultiplex.mockClear();

    pending.value = 0;
    h1.onWriteDigested();
    await flush();
    expect(api.wakeTerminalDrainMultiplex).toHaveBeenCalledTimes(1);
    waits[0]?.resolve(new ArrayBuffer(0));
    await flush();
    expect(waits).toHaveLength(2);
    expect(waits[1]?.ids.slice().sort()).toEqual(['s1', 's2']);
    h1.dispose();
    h2.dispose();
  });
});

describe('可见性只调时延：hide / show 不把会话踢出请求集合', () => {
  it('hide：会话仍在请求集合、带后台标记，隐藏期间的数据照常分发（无损）', async () => {
    const w1 = vi.fn();
    const h1 = registerTerminalDrainConsumer('s1', deps('s1', w1));
    await flush();
    expect(waits).toHaveLength(1);
    expect(waits[0]?.backgroundIds).toEqual([]);
    api.wakeTerminalDrainMultiplex.mockClear();

    h1.hide();
    await flush();
    // 会话集合没变、标记变了：仍要让后端以新请求重启
    expect(api.wakeTerminalDrainMultiplex).toHaveBeenCalledTimes(1);
    waits[0]?.resolve(new ArrayBuffer(0));
    await flush();
    expect(waits).toHaveLength(2);
    expect(waits[1]?.ids).toEqual(['s1']);
    expect(waits[1]?.backgroundIds).toEqual(['s1']);
    expect(__eligibleTerminalDrainIdsForTest()).toEqual(['s1']);

    waits[1]?.resolve(encodeFrames([{ id: 's1', data: bytes('hidden output') }]));
    await flush();
    expect(w1).toHaveBeenCalledTimes(1);
    expect(textOf(w1.mock.calls[0]![0] as ArrayBuffer)).toBe('hidden output');
    // 后续请求继续带着后台标记（不是写完一次就断）
    expect(waits).toHaveLength(3);
    expect(waits[2]?.backgroundIds).toEqual(['s1']);
    h1.dispose();
  });

  it('show：清除后台标记并 wake，积压由后端立即放行', async () => {
    const h1 = registerTerminalDrainConsumer('s1', deps('s1', vi.fn()));
    await flush();
    h1.hide();
    await flush();
    waits[0]?.resolve(new ArrayBuffer(0));
    await flush();
    expect(waits[1]?.backgroundIds).toEqual(['s1']);
    api.wakeTerminalDrainMultiplex.mockClear();

    h1.show();
    await flush();
    expect(api.wakeTerminalDrainMultiplex).toHaveBeenCalledTimes(1);
    waits[1]?.resolve(new ArrayBuffer(0));
    await flush();
    expect(waits).toHaveLength(3);
    expect(waits[2]?.ids).toEqual(['s1']);
    expect(waits[2]?.backgroundIds).toEqual([]);
    h1.dispose();
  });

  it('hide / show 幂等：可见性未变不发 wake', async () => {
    const h1 = registerTerminalDrainConsumer('s1', deps('s1', vi.fn()));
    await flush();
    api.wakeTerminalDrainMultiplex.mockClear();

    h1.show(); // 本来就可见
    await flush();
    expect(api.wakeTerminalDrainMultiplex).not.toHaveBeenCalled();

    h1.hide();
    await flush();
    expect(api.wakeTerminalDrainMultiplex).toHaveBeenCalledTimes(1);
    waits[0]?.resolve(new ArrayBuffer(0));
    await flush();

    api.wakeTerminalDrainMultiplex.mockClear();
    h1.hide(); // 已经隐藏
    await flush();
    expect(api.wakeTerminalDrainMultiplex).not.toHaveBeenCalled();
    expect(waits).toHaveLength(2);
    h1.dispose();
  });

  it('多个会话：只有隐藏的带后台标记，可见的保持即时', async () => {
    const h1 = registerTerminalDrainConsumer('s1', deps('s1', vi.fn()));
    const h2 = registerTerminalDrainConsumer('s2', deps('s2', vi.fn()));
    await flush();
    h1.hide();
    await flush();
    waits[0]?.resolve(new ArrayBuffer(0));
    await flush();
    expect(waits[1]?.ids.slice().sort()).toEqual(['s1', 's2']);
    expect(waits[1]?.backgroundIds).toEqual(['s1']);
    h1.dispose();
    h2.dispose();
  });

  it('隐藏会话 dispose 后不再出现在请求集合里', async () => {
    const h1 = registerTerminalDrainConsumer('s1', deps('s1', vi.fn()));
    await flush();
    h1.hide();
    await flush();
    h1.dispose();
    waits[0]?.resolve(new ArrayBuffer(0));
    await flush();
    // 无可消费会话 → 循环退出
    expect(waits).toHaveLength(1);
    expect(__eligibleTerminalDrainIdsForTest()).toEqual([]);
  });
});

describe('全局循环的韧性（全部终端的唯一消费通道）', () => {
  it('拉取失败后退避重试并恢复消费，而不是停摆到下一次无关唤醒', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout'] });
    const w1 = vi.fn();
    // 注册那一刻就会同步发出第一次拉取 —— 失败桩必须先就位
    api.drainTerminalWaitMulti
      .mockRejectedValueOnce(new Error('ipc down'))
      .mockRejectedValueOnce(new Error('ipc still down'));
    const h1 = registerTerminalDrainConsumer('s1', deps('s1', w1));
    await flush();
    expect(api.drainTerminalWaitMulti).toHaveBeenCalledTimes(1);

    // 首次退避：起点之前不重试
    await vi.advanceTimersByTimeAsync(DRAIN_RETRY_MIN_MS - 1);
    expect(api.drainTerminalWaitMulti).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    await flush();
    expect(api.drainTerminalWaitMulti).toHaveBeenCalledTimes(2);

    // 第二次失败：退避翻倍（2 × 起点之前不重试）
    await vi.advanceTimersByTimeAsync(DRAIN_RETRY_MIN_MS);
    expect(api.drainTerminalWaitMulti).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(DRAIN_RETRY_MIN_MS);
    await flush();
    expect(api.drainTerminalWaitMulti).toHaveBeenCalledTimes(3);

    // 第三次成功（setupWaits 的挂起桩）→ 恢复正常消费：数据照常分发
    expect(waits).toHaveLength(1);
    expect(waits[0]?.ids).toEqual(['s1']);
    waits[0]?.resolve(encodeFrames([{ id: 's1', data: bytes('recovered') }]));
    await flush();
    expect(w1).toHaveBeenCalledTimes(1);
    expect(textOf(w1.mock.calls[0]![0] as ArrayBuffer)).toBe('recovered');
    h1.dispose();
  });

  it('退避等待期间会话全部注销：不再发起请求', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout'] });
    api.drainTerminalWaitMulti.mockRejectedValueOnce(new Error('ipc down'));
    const h1 = registerTerminalDrainConsumer('s1', deps('s1', vi.fn()));
    await flush();
    h1.dispose();
    await vi.advanceTimersByTimeAsync(DRAIN_RETRY_MIN_MS * 2);
    expect(api.drainTerminalWaitMulti).toHaveBeenCalledTimes(1);
    expect(waits).toHaveLength(0);
  });
});
