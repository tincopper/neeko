// @vitest-environment jsdom
import { render, act } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { flushMicrotasks } from '@/testing/async';
import { invoke } from '@/testing/tauriCore';

import {
  __eligibleTerminalDrainIdsForTest,
  __resetTerminalDrainMultiplexForTest,
} from '../../api/terminalDrainMultiplex';
import type { CacheEntry, TerminalStrategy } from '../../strategies/types';
import TerminalViewBase from '../TerminalViewBase';

/**
 * **会话生命周期与瞬态 props 解耦**（`TerminalViewBase` 的单 effect 拆分）。
 *
 * 旧实现把 `fontSize` / `fontFamily` / `onSessionCreated` 都放在主 effect 的依赖里：改一次字号，
 * **可见**终端就走一遍 cleanup → setup —— WebGL 挂起再重建、drain 控制面 hide → show 各发一次
 * wake、`createFitScheduler` 的去重基线被清空。会话身份（cacheKey / 任务 / agent / 接回目标）
 * 一个都没变，这些重建全是白付的代价。
 *
 * 不变式（缺一条即失效）：
 * 1. 字体变化只改 xterm options + 重新 fit：不重跑生命周期 effect（零 GL suspend/resume、
 *    零 drain wake、会话不重建、turnView 不回落 connecting）；
 * 2. 回调身份变化（`onSessionCreated`）同样不重跑 —— 它是事件出口，不是会话身份；
 * 3. 字体变化后 fit 的结果照常同步到 PTY（触发源 1 仍然成立）。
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

// 渲染器生命周期：全部替换成 spy —— 「生命周期 effect 有没有重跑」靠它们与 wake 计数观测。
const glMocks = vi.hoisted(() => ({
  applyRenderer: vi.fn().mockResolvedValue(undefined),
  hideWebglRenderer: vi.fn(),
  showWebglRenderer: vi.fn(),
}));
vi.mock('@/shared/utils/terminal', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/shared/utils/terminal')>()),
  ...glMocks,
  safeDisposeTerminal: vi.fn(),
}));

vi.mock('@/shared/utils/terminalInput', () => ({
  setupTerminalInput: () => ({ dispose: vi.fn() }),
}));

const invokeMock = vi.mocked(invoke);

const CACHE_KEY = 'keyA';
const SESSION_ID = 'session-A';

const createSessionMock = vi.fn<TerminalStrategy['createSession']>();
const resizeMock = vi.fn<TerminalStrategy['resize']>();

function makeStrategy(cache: Map<string, CacheEntry>, fontSize: number): TerminalStrategy {
  return {
    kind: 'local',
    cacheKey: CACHE_KEY,
    cache,
    rebuildCallbacks: new Map(),
    wrapperRefs: new Map(),
    createSession: createSessionMock,
    resize: resizeMock,
    closeSession: vi.fn().mockResolvedValue(undefined),
    agentDelayMs: 0,
    fontSize,
    fontFamily: 'Mono',
    gpuAccel: true,
  };
}

/** 已发出的多路请求的后台标记序列（hide/show 各会让下一轮请求的标记翻转一次）。 */
function requestedBackgroundIds(): string[][] {
  return invokeMock.mock.calls
    .filter(([cmd]) => cmd === 'terminal_drain_wait_multi')
    .map(([, args]) => [...(args as { backgroundIds: string[] }).backgroundIds]);
}

function wakeCalls(): number {
  return invokeMock.mock.calls.filter(([cmd]) => cmd === 'terminal_drain_multi_wake').length;
}

/** 所有「生命周期 effect 重跑」的可观测痕迹，取一次快照。 */
function lifecycleTraces() {
  return {
    wakes: wakeCalls(),
    backgrounds: JSON.stringify(requestedBackgroundIds()),
    gl: [glMocks.hideWebglRenderer, glMocks.showWebglRenderer].reduce(
      (sum, spy) => sum + spy.mock.calls.length,
      0,
    ),
    sessions: createSessionMock.mock.calls.length,
  };
}

beforeEach(() => {
  createSessionMock.mockReset();
  createSessionMock.mockResolvedValue(SESSION_ID);
  resizeMock.mockReset();
  resizeMock.mockResolvedValue(undefined);
  __resetTerminalDrainMultiplexForTest();
  for (const spy of Object.values(glMocks)) spy.mockClear();
  invokeMock.mockReset();
  invokeMock.mockImplementation((cmd: string) => {
    if (cmd === 'terminal_drain_wait_multi') {
      return new Promise<ArrayBuffer>(() => {});
    }
    return Promise.resolve(undefined);
  });
});

/** 挂到一个「已就绪」的可见终端：会话已建、drain 已挂上长轮询。 */
async function mountReady(cache: Map<string, CacheEntry>, fontSize = 13) {
  const view = render(
    <TerminalViewBase
      strategy={makeStrategy(cache, fontSize)}
      tabAgentId={null}
      activeTabId="tA"
    />,
  );
  await act(async () => {
    await flushMicrotasks();
  });
  expect(invokeMock).toHaveBeenCalledWith(
    'terminal_drain_wait_multi',
    expect.objectContaining({ sessionIds: [SESSION_ID] }),
  );
  return view;
}

describe('TerminalViewBase：会话生命周期与瞬态 props 解耦', () => {
  it('改字号只同步字体并重新 fit，不重跑生命周期 effect', async () => {
    // fit 由 rAF + 120ms trailing 调度：接管时钟推进它。
    vi.useFakeTimers();
    const cache = new Map<string, CacheEntry>();
    const view = await mountReady(cache);
    const entry = cache.get(CACHE_KEY);
    if (!entry) throw new Error('cache entry missing');
    // fit 改变本地网格（字号变大 → 行列变少）⇒ 触发一次 PTY 同步
    (entry.fitAddon as unknown as { fit: () => void }).fit = () => {
      (entry.term as unknown as { cols: number }).cols = 64;
      (entry.term as unknown as { rows: number }).rows = 20;
    };
    resizeMock.mockClear();
    const before = lifecycleTraces();

    view.rerender(
      <TerminalViewBase strategy={makeStrategy(cache, 18)} tabAgentId={null} activeTabId="tA" />,
    );

    // ① 字体真的同步到了活着的终端上（options 就地更新，不是换一个终端）
    expect(cache.get(CACHE_KEY)).toBe(entry);
    expect(entry.term.options.fontSize).toBe(18);
    expect(entry.term.options.fontFamily).toContain('Mono');
    expect(entry.term.options.lineHeight).toBe(1);

    // ② 生命周期 effect 没有重跑：没有 GL 挂起/恢复、没有 drain hide/show、没有重建会话
    expect(lifecycleTraces()).toEqual(before);

    // ③ fit 的结果照常同步到 PTY（字体触发源仍然有效）
    await act(async () => {
      await vi.advanceTimersByTimeAsync(120);
    });
    expect(resizeMock).toHaveBeenCalledWith(SESSION_ID, 64, 20);
    expect(lifecycleTraces()).toEqual({ ...before, wakes: before.wakes });
  });

  it('onSessionCreated 身份变化不重跑生命周期 effect，且创建中的会话用最新回调', async () => {
    const cache = new Map<string, CacheEntry>();
    let resolveSession: (id: string) => void = () => {};
    createSessionMock.mockImplementation(
      () =>
        new Promise<string>((resolve) => {
          resolveSession = resolve;
        }),
    );
    const first = vi.fn();
    const view = render(
      <TerminalViewBase
        strategy={makeStrategy(cache, 13)}
        tabAgentId={null}
        activeTabId="tA"
        onSessionCreated={first}
      />,
    );
    // 会话还在创建中（createSession 未返回）：回调身份变了
    await act(async () => {
      await flushMicrotasks();
    });
    expect(createSessionMock).toHaveBeenCalledTimes(1);
    const latest = vi.fn();
    view.rerender(
      <TerminalViewBase
        strategy={makeStrategy(cache, 13)}
        tabAgentId={null}
        activeTabId="tA"
        onSessionCreated={latest}
      />,
    );

    resolveSession(SESSION_ID);

    // 只建了一条会话；回调取最新身份（回调是事件出口，读 ref，不是 effect 依赖）
    await act(async () => {
      await flushMicrotasks();
    });
    expect(latest).toHaveBeenCalledWith(SESSION_ID);
    expect(createSessionMock).toHaveBeenCalledTimes(1);
    expect(first).not.toHaveBeenCalled();
    expect(glMocks.showWebglRenderer).not.toHaveBeenCalled();
    expect(glMocks.hideWebglRenderer).not.toHaveBeenCalled();
    await act(async () => {
      await flushMicrotasks();
    });
    expect(__eligibleTerminalDrainIdsForTest()).toEqual([SESSION_ID]);
  });
});
