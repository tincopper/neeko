// @vitest-environment jsdom
import { emit } from '@tauri-apps/api/event';
import { act, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useAgentStore } from '@/shared/store/agentStore';
import type { AgentConfig } from '@/shared/types';
import { flushMicrotasks } from '@/testing/async';
import { invoke } from '@/testing/tauriCore';

import { __resetTerminalDrainMultiplexForTest } from '../../api/terminalDrainMultiplex';
import type { CacheEntry, TerminalStrategy } from '../../strategies/types';
import TerminalViewBase from '../TerminalViewBase';

/**
 * `initialPrompt`：**先开 agent TUI，再把指令作为第一条用户消息投递**。
 *
 * 这一档存在的理由是一个真实的空白终端：只有 headless `-p` 的 CLI（`pi` / `claude`）
 * 被拼成 `pi -p '<指令>'` 时不会显示任何 TUI —— `-p` 是「跑完才输出」的形态，而工具审批
 * 也无人应答。用户看到的是一块空白终端，于是报告「run with agent 根本打不开对应的 agent」。
 *
 * 判据（缺一条即失效）：
 * 1. 自动拉起仍然发生（`buildAgentCommand` 那条 emit 照旧）—— 指令不是替代它，而是接在它后面；
 * 2. 指令用 **bracketed paste** 包住（多行原样落进输入框，不会在第一个换行处提交）；
 * 3. 提交是**单独一笔** `\r`（与团队投递的两笔协议同形）；
 * 4. 成功投递后回调一次 `onInitialPromptConsumed`（宿主据此清掉 tab 上的标记，避免重挂载
 *    时把同一条指令再发一次）；
 * 5. 没有 `tabAgentId` 时**不投递**（没有 TUI 可投，写进去只会变成 shell 的输入）。
 */

// ── xterm 替身：只保留 TerminalViewBase 实际触碰的表面（同 TerminalViewBase.attach.test）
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
const emitMock = vi.mocked(emit);

const FRESH_ID = 'fresh-session-1';
const CACHE_KEY = 'keyA';
const AGENT_ID = 'pi';
const PROMPT = 'Title: 修个 bug\n\nDescription:\n第一行\n第二行';

function makeStrategy(cache: Map<string, CacheEntry>): TerminalStrategy {
  return {
    kind: 'local',
    cacheKey: CACHE_KEY,
    cache,
    rebuildCallbacks: new Map(),
    wrapperRefs: new Map(),
    createSession: vi.fn().mockResolvedValue(FRESH_ID),
    resize: vi.fn().mockResolvedValue(undefined),
    closeSession: vi.fn().mockResolvedValue(undefined),
    agentDelayMs: 0,
    fontSize: 13,
    fontFamily: 'Mono',
    gpuAccel: false,
  };
}

/**
 * 后端替身：**首笔 drain 返回一段启动输出（banner），之后长轮询永久挂起**。
 *
 * 自动拉起在「启动命令之后出现新输出、再静默 `AGENT_READY_QUIET_MS`」才投递正文
 * （TUI 就绪的可观测近似）。没有这段 banner 就等于 TUI 从未启动 —— 投递只会发生在
 * 20s 超时兜底之后，本文件的 2s 断言会失败。
 */
function encodeDrainFrame(sessionId: string, payload: Uint8Array): ArrayBuffer {
  const id = new TextEncoder().encode(sessionId);
  const out = new Uint8Array(4 + id.length + 4 + payload.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, id.length, true);
  out.set(id, 4);
  view.setUint32(4 + id.length, payload.length, true);
  out.set(payload, 8 + id.length);
  return out.buffer;
}

function mockBackend(): void {
  let sentBanner = false;
  const banner = new TextEncoder().encode('pi banner');
  invokeMock.mockImplementation((cmd: string, args?: Record<string, unknown>) => {
    switch (cmd) {
      case 'terminal_drain_wait_multi': {
        if (!sentBanner) {
          sentBanner = true;
          const ids = (args?.sessionIds as string[] | undefined) ?? [FRESH_ID];
          const frame = encodeDrainFrame(ids[0] ?? FRESH_ID, banner);
          return new Promise<ArrayBuffer>((resolve) => setTimeout(() => resolve(frame), 20));
        }
        return new Promise<ArrayBuffer>(() => {});
      }
      case 'terminal_drain':
        return Promise.resolve(new ArrayBuffer(0));
      default:
        return Promise.resolve(undefined);
    }
  });
}

/** 所有 `terminal-input-{id}` 的写入（按发生顺序）—— 自动拉起与初始消息都走这里。 */
function terminalInputWrites(): string[] {
  const decoder = new TextDecoder();
  return emitMock.mock.calls
    .filter(([name]) => String(name).startsWith('terminal-input'))
    .map(([, payload]) => decoder.decode(Uint8Array.from(payload as number[])));
}

beforeEach(() => {
  __resetTerminalDrainMultiplexForTest();
  emitMock.mockClear();
  invokeMock.mockReset();
  mockBackend();
  useAgentStore.getState().setAgents([
    // `pi` 的真实形态：只有 headless `-p`，没有交互式 prefill。
    { id: AGENT_ID, name: 'Pi', command: 'pi', args: [], prompt_args: ['-p'] } as AgentConfig,
  ]);
});

afterEach(() => {
  useAgentStore.setState({ agents: null, loading: false });
});

describe('initialPrompt — 开 TUI 之后投递第一条消息', () => {
  it('先发 agent 命令，再用 bracketed paste + 单独回车投递指令，并回调一次', async () => {
    // 自动拉起要等 AGENT_READY_QUIET_MS（500ms）静默窗口：接管时钟推进它。
    vi.useFakeTimers();
    const onConsumed = vi.fn();
    render(
      <TerminalViewBase
        strategy={makeStrategy(new Map())}
        tabAgentId={AGENT_ID}
        activeTabId="tA"
        initialPrompt={PROMPT}
        onInitialPromptConsumed={onConsumed}
      />,
    );

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1500);
    });
    expect(terminalInputWrites().length).toBeGreaterThanOrEqual(3);

    const writes = terminalInputWrites();
    // ① 自动拉起照旧：`pi\r`（不是 `pi -p '<指令>'`）
    expect(writes[0]).toBe('pi\r');
    // ② 指令包在 bracketed paste 里（多行原样，不在这里提交）
    expect(writes[1]).toBe(`\x1b[200~${PROMPT}\x1b[201~`);
    // ③ 提交是单独一笔回车
    expect(writes[2]).toBe('\r');
    // ④ 投递成功 ⇒ 宿主把 tab 上那份清掉（否则重挂载会再发一次）
    await act(async () => {
      await flushMicrotasks();
    });
    expect(onConsumed).toHaveBeenCalledTimes(1);
  });

  it('有 taskCommand 时不投递（PTY 直接跑那条命令，没有可打字的 TUI）', async () => {
    vi.useFakeTimers();
    const onConsumed = vi.fn();
    render(
      <TerminalViewBase
        strategy={makeStrategy(new Map())}
        tabAgentId={AGENT_ID}
        activeTabId="tA"
        taskCommand="pi -p 'do it'"
        initialPrompt={PROMPT}
        onInitialPromptConsumed={onConsumed}
      />,
    );

    // 跑到「无任何待执行定时器」：drain 的 20ms 与自动拉起的 0ms 都会执行。
    await act(async () => {
      await vi.runAllTimersAsync();
    });
    expect(invokeMock).toHaveBeenCalled();

    expect(terminalInputWrites()).toHaveLength(0);
    expect(onConsumed).not.toHaveBeenCalled();
  });

  it('没有 tabAgentId：没有 TUI 可投，一个字节都不写', async () => {
    vi.useFakeTimers();
    const onConsumed = vi.fn();
    render(
      <TerminalViewBase
        strategy={makeStrategy(new Map())}
        tabAgentId={null}
        activeTabId="tA"
        initialPrompt={PROMPT}
        onInitialPromptConsumed={onConsumed}
      />,
    );

    await act(async () => {
      await vi.runAllTimersAsync();
    });
    expect(invokeMock).toHaveBeenCalled();

    expect(terminalInputWrites()).toHaveLength(0);
    expect(onConsumed).not.toHaveBeenCalled();
  });
});
