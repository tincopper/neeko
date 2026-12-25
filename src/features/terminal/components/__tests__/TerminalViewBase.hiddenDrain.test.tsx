// @vitest-environment jsdom
import { render, screen, act } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { hideWebglRenderer, showWebglRenderer } from '@/shared/utils/terminal';
import { flushMicrotasks } from '@/testing/async';
import { invoke } from '@/testing/tauriCore';

import {
  __eligibleTerminalDrainIdsForTest,
  __resetTerminalDrainMultiplexForTest,
} from '../../api/terminalDrainMultiplex';
import type { CacheEntry, TerminalStrategy } from '../../strategies/types';
import TerminalViewBase from '../TerminalViewBase';

/**
 * **隐藏（切走但没关）的终端必须无损继续消费输出。**
 *
 * 回归钉子：`8d100c3e`（T6）在 cleanup（tab 切走）时把会话 drain 切到**分离态**并暂停消费。
 * 分离态是为「关 tab + 后台运行」设计的 —— 后端只保留尾部 256KB、丢最旧的字节。agent TUI
 * 是差量重绘：只重画它认为变过的行。隐藏期间状态行 / spinner 持续输出，约一两分钟就开始丢
 * 字节；切回后 xterm 吃到的是有缺口的字节流，屏幕与 TUI 的内部模型错位 —— 内容重叠、局部
 * 永不更新。切回时 fit 发的 resize 尺寸未变 ⇒ 没有 SIGWINCH ⇒ TUI 不整屏重绘，只有手动拖拽
 * 改变尺寸才自愈。
 *
 * 不变式（缺一条即失效）：
 * 1. 切走 tab 不触碰分离态（`detach_terminal_session` 零调用）—— 它只属于 `destroyCache(keepSession)`；
 * 2. 隐藏会话仍在多路复用的请求集合里（与可见会话并列）；
 * 3. 隐藏期间到达的输出照常写入终端。
 */

// ── xterm 替身：只保留 TerminalViewBase 实际触碰的表面（惯例同 TerminalViewBase.attach.test）
const xtermMocks = vi.hoisted(() => {
  class MockTerminal {
    cols = 80;
    rows = 24;
    options: Record<string, unknown> = {};
    unicode = { activeVersion: '' as string };
    buffer = { active: { viewportY: 0, baseY: 0 } };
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
    dispose() {}
  }
  class MockFitAddon {
    fit() {}
  }
  class MockUnicode11Addon {
    dispose() {}
  }
  return { MockTerminal, MockFitAddon, MockUnicode11Addon };
});

vi.mock('@xterm/xterm', () => ({ Terminal: xtermMocks.MockTerminal }));
vi.mock('@xterm/addon-fit', () => ({ FitAddon: xtermMocks.MockFitAddon }));
vi.mock('@xterm/addon-unicode11', () => ({ Unicode11Addon: xtermMocks.MockUnicode11Addon }));

// 渲染器 / 终端销毁：jsdom 无 GPU/字体测量，走既有终端测试的替身面。
vi.mock('@/shared/utils/terminal', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/shared/utils/terminal')>()),
  applyRenderer: vi.fn().mockResolvedValue(undefined),
  hideWebglRenderer: vi.fn(),
  showWebglRenderer: vi.fn(),
  safeDisposeTerminal: vi.fn(),
}));

vi.mock('@/shared/utils/terminalInput', () => ({
  setupTerminalInput: () => ({ dispose: vi.fn() }),
}));

const invokeMock = vi.mocked(invoke);
const encoder = new TextEncoder();
const decoder = new TextDecoder();

const CACHE_KEY_A = 'keyA';
const CACHE_KEY_B = 'keyB';

const createSessionMock = vi.fn<TerminalStrategy['createSession']>();

function makeStrategy(cache: Map<string, CacheEntry>, cacheKey: string): TerminalStrategy {
  return {
    kind: 'local',
    cacheKey,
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
}

/** 挂起的 `terminal_drain_wait_multi` 的 resolve 桩（测试充当后端：决定何时、以什么返回）。 */
let pendingResolves: Array<(buf: ArrayBuffer) => void> = [];

function mockBackend(): void {
  invokeMock.mockImplementation((cmd: string) => {
    if (cmd === 'terminal_drain_wait_multi') {
      return new Promise<ArrayBuffer>((resolve) => {
        pendingResolves.push(resolve);
      });
    }
    return Promise.resolve(cmd === 'detach_terminal_session' ? true : undefined);
  });
}

/** 已发出的多路请求，按先后顺序取各自的会话集合。 */
function requestedIds(): string[][] {
  return invokeMock.mock.calls
    .filter(([cmd]) => cmd === 'terminal_drain_wait_multi')
    .map(([, args]) => [...(args as { sessionIds: string[] }).sessionIds].sort());
}

/** 同上，取后台（隐藏）标记：隐藏会话留在集合里，只是让后端按时延预算放行。 */
function requestedBackgroundIds(): string[][] {
  return invokeMock.mock.calls
    .filter(([cmd]) => cmd === 'terminal_drain_wait_multi')
    .map(([, args]) => [...(args as { backgroundIds: string[] }).backgroundIds].sort());
}

function wakeCalls(): number {
  return invokeMock.mock.calls.filter(([cmd]) => cmd === 'terminal_drain_multi_wake').length;
}

function detachCalls(): unknown[][] {
  return invokeMock.mock.calls.filter(([cmd]) => cmd === 'detach_terminal_session');
}

/** 后端帧编码（与 terminalDrainMultiplex.test 同构）：`[u32 id_len][id][u32 data_len][data]`。 */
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

function resolveLatestWait(buf: ArrayBuffer): void {
  pendingResolves.pop()?.(buf);
}

const hideWebgl = vi.mocked(hideWebglRenderer);
const showWebgl = vi.mocked(showWebglRenderer);

beforeEach(() => {
  createSessionMock.mockReset();
  __resetTerminalDrainMultiplexForTest();
  pendingResolves = [];
  invokeMock.mockReset();
  mockBackend();
  hideWebgl.mockClear();
  showWebgl.mockClear();
});

describe('隐藏终端无损消费（切 tab 回归）', () => {
  it('切走 tab：不切分离态，隐藏期间到达的输出照常写入终端', async () => {
    const cache = new Map<string, CacheEntry>();
    createSessionMock.mockResolvedValue('session-A');
    const view = render(
      <TerminalViewBase
        strategy={makeStrategy(cache, CACHE_KEY_A)}
        tabAgentId={null}
        activeTabId="tA"
      />,
    );
    await act(async () => {
      await flushMicrotasks();
    });
    expect(requestedIds()).toEqual([['session-A']]);
    view.unmount();

    // ① 分离态只属于「关 tab + 后台运行」：切走不得让后端开始丢字节
    expect(detachCalls()).toHaveLength(0);
    // 切走 = 隐藏：通知后端「按时延预算放行」（wake 让挂起请求以新标记重启）
    expect(wakeCalls()).toBe(1);

    // ② 请求集合变更时后端以空返回应答、前端按最新集合重发 —— 隐藏会话必须仍在集合里
    resolveLatestWait(new ArrayBuffer(0));
    await act(async () => {
      await flushMicrotasks();
    });
    expect(requestedIds()).toHaveLength(2);
    expect(requestedIds()[1]).toEqual(['session-A']);
    expect(requestedBackgroundIds()[1]).toEqual(['session-A']);

    // ③ 隐藏期间的输出无损写入 xterm（写入的唯一出口是 entry 持有的终端实例）
    const entry = cache.get(CACHE_KEY_A);
    if (!entry) throw new Error('cache entry missing');
    const write = vi.fn((_data: Uint8Array, cb?: () => void) => cb?.());
    entry.term.write = write;
    resolveLatestWait(encodeFrames([{ id: 'session-A', data: encoder.encode('hidden output') }]));
    await act(async () => {
      await flushMicrotasks();
    });
    expect(write).toHaveBeenCalledTimes(1);
    expect(decoder.decode(write.mock.calls[0]![0] as Uint8Array)).toBe('hidden output');
    // 消化后继续续挂（不是写完一次就断），且仍是后台身份
    await act(async () => {
      await flushMicrotasks();
    });
    expect(requestedIds()).toHaveLength(3);
    expect(requestedIds()[2]).toEqual(['session-A']);
    expect(requestedBackgroundIds()[2]).toEqual(['session-A']);
  });

  it('终端 tab 切到另一个终端 tab：隐藏的那个与可见的并列留在请求集合里', async () => {
    // 同一组件实例、cacheKey 变 —— 真实 app 的切换形态（两次 render 是两个实例，绕不开 cleanup）
    const cache = new Map<string, CacheEntry>();
    createSessionMock.mockResolvedValueOnce('session-A').mockResolvedValueOnce('session-B');
    const view = render(
      <TerminalViewBase
        strategy={makeStrategy(cache, CACHE_KEY_A)}
        tabAgentId={null}
        activeTabId="tA"
      />,
    );
    await act(async () => {
      await flushMicrotasks();
    });
    expect(requestedIds()).toEqual([['session-A']]);

    view.rerender(
      <TerminalViewBase
        strategy={makeStrategy(cache, CACHE_KEY_B)}
        tabAgentId={null}
        activeTabId="tB"
      />,
    );
    await act(async () => {
      await flushMicrotasks();
    });
    expect(createSessionMock).toHaveBeenCalledTimes(2);

    expect(detachCalls()).toHaveLength(0);
    resolveLatestWait(new ArrayBuffer(0));
    await act(async () => {
      await flushMicrotasks();
    });
    expect(requestedIds()).toHaveLength(2);
    expect(requestedIds()[1]).toEqual(['session-A', 'session-B']);
    // 切走的 A 带后台标记，新激活的 B 是前台
    expect(requestedBackgroundIds()[1]).toEqual(['session-A']);
  });

  it('切回 tab（复用缓存条目重挂载）：原会话续挂，全程不触碰分离态', async () => {
    const cache = new Map<string, CacheEntry>();
    createSessionMock.mockResolvedValue('session-A');
    const strategy = makeStrategy(cache, CACHE_KEY_A);
    const view = render(
      <TerminalViewBase strategy={strategy} tabAgentId={null} activeTabId="tA" />,
    );
    await act(async () => {
      await flushMicrotasks();
    });
    expect(requestedIds()).toEqual([['session-A']]);
    view.unmount();

    render(<TerminalViewBase strategy={strategy} tabAgentId={null} activeTabId="tA" />);
    await act(async () => {
      await flushMicrotasks();
    });
    expect(screen.queryByText('Connecting...')).not.toBeInTheDocument();

    expect(createSessionMock).toHaveBeenCalledTimes(1);
    expect(detachCalls()).toHaveLength(0);
    expect(__eligibleTerminalDrainIdsForTest()).toEqual(['session-A']);
    // 切回 = 重新可见：恢复前台身份（后端积压立即放行），而不是继续按时延预算
    resolveLatestWait(new ArrayBuffer(0));
    await act(async () => {
      await flushMicrotasks();
    });
    expect(requestedIds()).toHaveLength(2);
    expect(requestedIds()[1]).toEqual(['session-A']);
    expect(requestedBackgroundIds()[1]).toEqual([]);
  });

  it('切走 → WebGL 转入暖集（hide）；切回 → 从暖集恢复（show）：都是条目上同一个终端', async () => {
    const cache = new Map<string, CacheEntry>();
    createSessionMock.mockResolvedValue('session-A');
    const strategy = makeStrategy(cache, CACHE_KEY_A);
    const view = render(
      <TerminalViewBase strategy={strategy} tabAgentId={null} activeTabId="tA" />,
    );
    await act(async () => {
      await flushMicrotasks();
    });
    expect(requestedIds()).toEqual([['session-A']]);
    const entry = cache.get(CACHE_KEY_A);
    if (!entry) throw new Error('cache entry missing');
    const term = entry.term;

    view.unmount();
    // 切走不销毁 GL：交给暖集（容量由 shared/utils/terminal 封顶）
    expect(hideWebgl).toHaveBeenCalled();
    expect(hideWebgl).toHaveBeenLastCalledWith(term);
    expect(showWebgl).not.toHaveBeenCalled();

    render(<TerminalViewBase strategy={strategy} tabAgentId={null} activeTabId="tA" />);
    expect(showWebgl).toHaveBeenCalled();
    expect(showWebgl).toHaveBeenLastCalledWith(term);
  });
});
