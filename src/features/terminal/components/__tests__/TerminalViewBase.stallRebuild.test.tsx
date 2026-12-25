// @vitest-environment jsdom
import { act, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { hideWebglRenderer } from '@/shared/utils/terminal';
import { flushMicrotasks } from '@/testing/async';
import { invoke } from '@/testing/tauriCore';

import {
  __eligibleTerminalDrainIdsForTest,
  __resetTerminalDrainMultiplexForTest,
} from '../../api/terminalDrainMultiplex';
import type { CacheEntry, TerminalStrategy } from '../../strategies/types';
import TerminalViewBase from '../TerminalViewBase';
import { TERMINAL_WRITE_STALL_MS } from '../terminalWritePipeline';

/**
 * **写流水线卡死时，自愈不许动会话。**
 *
 * 旧实现的 stall 哨兵直接走 `refreshTerminalEntry`（agent 切换用的那套）：关掉 PTY、销毁条目、
 * 重建一条**新**会话。对跑着任务的 agent 这是毁灭性的 —— 而卡死的只是渲染这一侧。
 *
 * 不变式（缺一条即失效）：
 * 1. `strategy.closeSession` 零调用、`createSession` 只有一次 —— 进程从头到尾是同一条；
 * 2. 条目是同一个对象，但 `term` 换成了新的（旧的已销毁），`sessionId` 不变；
 * 3. 换完请 TUI 整屏重绘（`repaint_terminal_session`，带原网格）；
 * 4. 视图重挂到新模拟器（旧元素离开 DOM，新元素进来）；
 * 5. drain 仍在消费这条会话，新输出写进新终端。
 */

// ── xterm 替身：记录每个实例，供断言「哪个被销毁、哪个在接收写入」
const xtermMocks = vi.hoisted(() => {
  class MockTerminal {
    cols = 80;
    rows = 24;
    options: Record<string, unknown> = {};
    disposed = false;
    unicode = { activeVersion: '' as string };
    buffer = { active: { viewportY: 0, baseY: 0 } };
    constructor() {
      xtermMocks.instances.push(this);
    }
    loadAddon() {}
    open() {}
    write(_data: Uint8Array, cb?: () => void) {
      cb?.();
    }
    onScroll() {
      return { dispose: () => {} };
    }
    focus() {}
    scrollToBottom() {}
    dispose() {
      this.disposed = true;
    }
  }
  class MockFitAddon {
    fit() {}
  }
  class MockUnicode11Addon {
    dispose() {}
  }
  const mocks = {
    instances: [] as MockTerminal[],
    MockTerminal,
    MockFitAddon,
    MockUnicode11Addon,
  };
  return mocks;
});

vi.mock('@xterm/xterm', () => ({ Terminal: xtermMocks.MockTerminal }));
vi.mock('@xterm/addon-fit', () => ({ FitAddon: xtermMocks.MockFitAddon }));
vi.mock('@xterm/addon-unicode11', () => ({ Unicode11Addon: xtermMocks.MockUnicode11Addon }));

// `safeDisposeTerminal` 用真实实现：本用例要断言「旧模拟器已销毁」。
vi.mock('@/shared/utils/terminal', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/shared/utils/terminal')>()),
  applyRenderer: vi.fn().mockResolvedValue(undefined),
  hideWebglRenderer: vi.fn(),
  showWebglRenderer: vi.fn(),
}));

const hideWebgl = vi.mocked(hideWebglRenderer);

vi.mock('@/shared/utils/terminalInput', () => ({
  setupTerminalInput: () => ({ dispose: vi.fn() }),
}));

const invokeMock = vi.mocked(invoke);
const encoder = new TextEncoder();
const decoder = new TextDecoder();

const CACHE_KEY = 'keyA';
const SESSION_ID = 'session-A';
const createSessionMock = vi.fn<TerminalStrategy['createSession']>();

type MockTerminal = (typeof xtermMocks.instances)[number];

/** 挂起的 `terminal_drain_wait_multi` 的 resolve 桩（测试充当后端）。 */
let pendingResolves: Array<(buf: ArrayBuffer) => void> = [];

function encodeFrames(frames: Array<{ id: string; data: Uint8Array }>): ArrayBuffer {
  const out: number[] = [];
  const pushU32 = (v: number) =>
    out.push(v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff);
  for (const frame of frames) {
    const idBytes = encoder.encode(frame.id);
    pushU32(idBytes.length);
    out.push(...idBytes);
    pushU32(frame.data.length);
    out.push(...frame.data);
  }
  return Uint8Array.from(out).buffer;
}

function requestedIds(): string[][] {
  return invokeMock.mock.calls
    .filter(([cmd]) => cmd === 'terminal_drain_wait_multi')
    .map(([, args]) => [...(args as { sessionIds: string[] }).sessionIds]);
}

beforeEach(() => {
  createSessionMock.mockReset();
  createSessionMock.mockResolvedValue(SESSION_ID);
  xtermMocks.instances.length = 0;
  __resetTerminalDrainMultiplexForTest();
  pendingResolves = [];
  invokeMock.mockReset();
  invokeMock.mockImplementation((cmd: string) => {
    if (cmd === 'terminal_drain_wait_multi') {
      return new Promise<ArrayBuffer>((resolve) => {
        pendingResolves.push(resolve);
      });
    }
    return Promise.resolve(undefined);
  });
  hideWebgl.mockClear();
  vi.useFakeTimers({ shouldAdvanceTime: true });
});

afterEach(() => {
  vi.useRealTimers();
});

describe('TerminalViewBase：写流水线卡死的自愈不动会话', () => {
  it('两个窗口无回调 ⇒ 只换模拟器、请 TUI 重绘、视图重挂；PTY 与会话原样', async () => {
    const cache = new Map<string, CacheEntry>();
    const closeSession = vi.fn().mockResolvedValue(undefined);
    const strategy: TerminalStrategy = {
      kind: 'local',
      cacheKey: CACHE_KEY,
      cache,
      rebuildCallbacks: new Map(),
      wrapperRefs: new Map(),
      createSession: createSessionMock,
      resize: vi.fn().mockResolvedValue(undefined),
      closeSession,
      agentDelayMs: 0,
      fontSize: 13,
      fontFamily: 'Mono',
      gpuAccel: false,
    };

    render(<TerminalViewBase strategy={strategy} tabAgentId={null} activeTabId="tA" />);
    await act(async () => {
      await flushMicrotasks();
    });
    expect(requestedIds()).toEqual([[SESSION_ID]]);

    const entry = cache.get(CACHE_KEY);
    if (!entry) throw new Error('cache entry missing');
    const wedged = entry.term as unknown as MockTerminal;
    const oldElement = entry.element;
    const stuckWrite = vi.fn();
    wedged.write = stuckWrite as unknown as MockTerminal['write'];

    // 后端送来一片输出：xterm 永远不回调（渲染这一侧卡死）
    pendingResolves.pop()?.(encodeFrames([{ id: SESSION_ID, data: encoder.encode('stream') }]));
    await act(async () => {
      await flushMicrotasks();
    });
    expect(stuckWrite).toHaveBeenCalledTimes(1);

    // 第一个窗口：只是起疑，什么都不该发生
    await vi.advanceTimersByTimeAsync(TERMINAL_WRITE_STALL_MS + 500);
    expect(entry.term).toBe(wedged);
    expect(invokeMock).not.toHaveBeenCalledWith('repaint_terminal_session', expect.anything());

    // 第二个窗口仍无回调：自愈（重建会让视图重挂 ⇒ 有 React 状态更新，包进 act）
    await act(async () => {
      await vi.advanceTimersByTimeAsync(TERMINAL_WRITE_STALL_MS + 500);
    });

    // ① 进程从头到尾是同一条
    expect(closeSession).not.toHaveBeenCalled();
    expect(createSessionMock).toHaveBeenCalledTimes(1);
    // ② 同一个条目，换了模拟器
    expect(cache.get(CACHE_KEY)).toBe(entry);
    expect(entry.term).not.toBe(wedged);
    expect(wedged.disposed).toBe(true);
    expect(entry.sessionId).toBe(SESSION_ID);
    // ③ 请 TUI 按原网格整屏重绘
    expect(invokeMock).toHaveBeenCalledWith('repaint_terminal_session', {
      sessionId: SESSION_ID,
      cols: 80,
      rows: 24,
    });
    // ④ 视图重挂到新模拟器（新元素回到文档，旧元素离开）
    await act(async () => {
      await flushMicrotasks();
    });
    expect(entry.element.isConnected).toBe(true);
    expect(oldElement.isConnected).toBe(false);
    // ⑤ drain 仍在消费这条会话；新输出写进新终端
    expect(__eligibleTerminalDrainIdsForTest()).toEqual([SESSION_ID]);
    const freshWrite = vi.fn((_data: Uint8Array, cb?: () => void) => cb?.());
    (entry.term as unknown as MockTerminal).write = freshWrite as unknown as MockTerminal['write'];
    pendingResolves.pop()?.(
      encodeFrames([{ id: SESSION_ID, data: encoder.encode('after rebuild') }]),
    );
    await act(async () => {
      await flushMicrotasks();
    });
    expect(freshWrite).toHaveBeenCalledTimes(1);
    expect(decoder.decode(freshWrite.mock.calls[0]?.[0] as Uint8Array)).toBe('after rebuild');
  });

  it('tab 已切走（视图卸载）时卡死：照样自愈，新模拟器按隐藏处理，不碰任何 DOM', async () => {
    const cache = new Map<string, CacheEntry>();
    const strategy: TerminalStrategy = {
      kind: 'local',
      cacheKey: CACHE_KEY,
      cache,
      rebuildCallbacks: new Map(),
      wrapperRefs: new Map(),
      createSession: createSessionMock,
      resize: vi.fn().mockResolvedValue(undefined),
      closeSession: vi.fn().mockResolvedValue(undefined),
      agentDelayMs: 0,
      fontSize: 13,
      fontFamily: 'Mono',
      gpuAccel: false,
    };

    const view = render(
      <TerminalViewBase strategy={strategy} tabAgentId={null} activeTabId="tA" />,
    );
    await act(async () => {
      await flushMicrotasks();
    });
    expect(requestedIds()).toEqual([[SESSION_ID]]);
    const entry = cache.get(CACHE_KEY);
    if (!entry) throw new Error('cache entry missing');
    const wedged = entry.term as unknown as MockTerminal;

    // 切走：终端转入隐藏（输出继续无损消费），没有视图挂在它上面
    view.unmount();
    expect(strategy.rebuildCallbacks.size).toBe(0);
    const stuckWrite = vi.fn();
    wedged.write = stuckWrite as unknown as MockTerminal['write'];
    await act(async () => {
      await flushMicrotasks();
    });
    expect(pendingResolves.length).toBeGreaterThan(0);
    pendingResolves.pop()?.(encodeFrames([{ id: SESSION_ID, data: encoder.encode('stream') }]));
    await act(async () => {
      await flushMicrotasks();
    });
    expect(stuckWrite).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(2 * TERMINAL_WRITE_STALL_MS + 1000);

    expect(cache.get(CACHE_KEY)).toBe(entry);
    expect(entry.term).not.toBe(wedged);
    expect(wedged.disposed).toBe(true);
    expect(invokeMock).toHaveBeenCalledWith('repaint_terminal_session', {
      sessionId: SESSION_ID,
      cols: 80,
      rows: 24,
    });
    // 新模拟器没有视图会替它做这一步 ⇒ 重建函数自己把它标成隐藏（GL 进暖集）
    expect(hideWebgl).toHaveBeenCalledWith(entry.term);
    expect(entry.element.isConnected).toBe(false);
    expect(__eligibleTerminalDrainIdsForTest()).toEqual([SESSION_ID]);
  });
});
