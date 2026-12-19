// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { invoke } from '@/testing/tauriCore';

import type { CacheEntry, EmulatorBindings } from '../../strategies/types';
import { bindEmulator, createTerminalEmulator, rebuildTerminalEmulator } from '../terminalEmulator';

/**
 * **stall 自愈只换模拟器，PTY 不动。**
 *
 * 写流水线卡死说明坏的是渲染这一侧（xterm / WebView），不是会话。旧实现复用 agent 切换的
 * `refreshTerminal`：把 PTY 关掉再建一条新会话 —— 对跑着任务的 agent 是毁灭性的，而它要修的
 * 只是屏幕。
 *
 * 不变式（缺一条即失效）：
 * 1. 换的是 `term` / `fitAddon` / `element` 与它们的接线（写流水线、输入控制器、文件链接）；
 * 2. 不换的是会话身份：`sessionId`、所有权（`attached`）、drain 控制面、事件监听 —— 进程继续跑；
 * 3. 新模拟器沿用原网格：隐藏期间没有 fit 可做，网格不对会把 TUI 的整屏重绘解析错；
 * 4. 换完请 TUI 整屏重绘（`repaint_terminal_session`），新屏幕才是可信的；
 * 5. 期间条目已被销毁 / 替换 ⇒ 丢弃新模拟器，不动任何东西。
 */

const xtermMocks = vi.hoisted(() => {
  interface Created {
    options: Record<string, unknown>;
    cols: number;
    rows: number;
    disposed: boolean;
    /** `open()` 被调用时宿主是否已在文档里。 */
    openedWithHostInDocument: boolean | null;
    write: ReturnType<typeof vi.fn>;
  }
  const created: Created[] = [];
  let host: HTMLElement | null = null;
  class MockTerminal {
    options: Record<string, unknown>;
    cols: number;
    rows: number;
    disposed = false;
    openedWithHostInDocument: boolean | null = null;
    unicode = { activeVersion: '' as string };
    buffer = { active: { viewportY: 0, baseY: 0 } };
    write = vi.fn((_data: Uint8Array, cb?: () => void) => cb?.());
    constructor(options: Record<string, unknown> = {}) {
      this.options = options;
      this.cols = (options.cols as number | undefined) ?? 80;
      this.rows = (options.rows as number | undefined) ?? 24;
      created.push(this);
    }
    loadAddon() {}
    open() {
      this.openedWithHostInDocument = host ? document.body.contains(host) : false;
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
  return {
    created,
    setHost: (h: HTMLElement | null) => (host = h),
    MockTerminal,
    MockFitAddon,
    MockUnicode11Addon,
  };
});

vi.mock('@xterm/xterm', () => ({ Terminal: xtermMocks.MockTerminal }));
vi.mock('@xterm/addon-fit', () => ({ FitAddon: xtermMocks.MockFitAddon }));
vi.mock('@xterm/addon-unicode11', () => ({ Unicode11Addon: xtermMocks.MockUnicode11Addon }));

const rendererMocks = vi.hoisted(() => ({
  applyRenderer: vi.fn().mockResolvedValue(undefined),
}));
vi.mock('@/shared/utils/terminal', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/shared/utils/terminal')>()),
  ...rendererMocks,
}));

const inputMocks = vi.hoisted(() => ({
  setupTerminalInput: vi.fn(() => ({ dispose: vi.fn() })),
}));
vi.mock('@/shared/utils/terminalInput', () => inputMocks);

const invokeMock = vi.mocked(invoke);
const DEPS = { fontSize: 13, fontFamily: 'Mono', gpuAccel: true };

function repaintCalls(): unknown[][] {
  return invokeMock.mock.calls.filter(([cmd]) => cmd === 'repaint_terminal_session');
}

/** 一个「会话已建好、接线已完成」的条目（模拟 TerminalViewBase 的创建分支收尾状态）。 */
async function makeBoundEntry(size: { cols: number; rows: number }): Promise<{
  entry: CacheEntry;
  bindings: EmulatorBindings;
  oldInputDispose: ReturnType<typeof vi.fn>;
}> {
  const emulator = await createTerminalEmulator({ ...DEPS, ...size });
  if (!emulator) throw new Error('emulator missing');
  const entry: CacheEntry = {
    ...emulator,
    sessionId: 's1',
    unlisten: null,
    inputController: null,
    attached: true,
  };
  const oldInputDispose = vi.fn();
  inputMocks.setupTerminalInput.mockReturnValueOnce({ dispose: oldInputDispose });
  const bindings: EmulatorBindings = {
    outputFilter: undefined,
    onOutputActivity: vi.fn(),
    onDigested: vi.fn(),
    onStalled: vi.fn(),
    sendInput: vi.fn(),
  };
  bindEmulator(entry, bindings);
  return { entry, bindings, oldInputDispose };
}

beforeEach(() => {
  xtermMocks.created.length = 0;
  xtermMocks.setHost(null);
  inputMocks.setupTerminalInput.mockClear();
  inputMocks.setupTerminalInput.mockReturnValue({ dispose: vi.fn() });
  rendererMocks.applyRenderer.mockClear();
  invokeMock.mockReset();
  invokeMock.mockResolvedValue(undefined);
});

describe('createTerminalEmulator — 构造', () => {
  it('给了宿主：先挂进去再 open（网格靠 fit 测出来，必须在文档里）', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    xtermMocks.setHost(host);

    const emulator = await createTerminalEmulator({ ...DEPS, host });

    expect(emulator).not.toBeNull();
    expect(host.contains(emulator?.element)).toBe(true);
    expect(xtermMocks.created.at(-1)?.openedWithHostInDocument).toBe(true);
    // 字体经 buildTerminalOptions 归一（mono 栈 + 图标 fallback），不是裸的 'Mono'
    expect(xtermMocks.created.at(-1)?.options).toMatchObject({
      fontSize: 13,
      fontFamily: expect.stringContaining('Mono'),
    });
    expect(rendererMocks.applyRenderer).toHaveBeenCalledWith(emulator?.term, true);
  });

  it('给了初始网格：按它建，open 时不在文档里也行（隐藏期间重建用）', async () => {
    const emulator = await createTerminalEmulator({ ...DEPS, cols: 100, rows: 30 });

    expect(emulator?.term.cols).toBe(100);
    expect(emulator?.term.rows).toBe(30);
    expect(emulator?.element.isConnected).toBe(false);
    expect(xtermMocks.created.at(-1)?.openedWithHostInDocument).toBe(false);
  });

  it('字体门闩期间被取消：不建模拟器', async () => {
    const emulator = await createTerminalEmulator({ ...DEPS, shouldAbort: () => true });

    expect(emulator).toBeNull();
    expect(xtermMocks.created).toHaveLength(0);
  });
});

describe('rebuildTerminalEmulator — stall 自愈只换模拟器', () => {
  it('换模拟器及其接线；会话身份与所有权不变；沿用原网格并请 TUI 重绘', async () => {
    const { entry, bindings, oldInputDispose } = await makeBoundEntry({ cols: 100, rows: 30 });
    const oldTerm = entry.term;
    const oldElement = entry.element;
    const oldPipeline = entry.writePipeline;
    const setupFileLinks = vi.fn();
    const onSwapped = vi.fn();

    const rebuilt = await rebuildTerminalEmulator(
      entry,
      () => true,
      { ...DEPS, setupFileLinks },
      onSwapped,
    );

    expect(rebuilt).toBe(true);
    // ① 换了模拟器本体与两侧接线，旧的被销毁
    expect(entry.term).not.toBe(oldTerm);
    expect(entry.element).not.toBe(oldElement);
    expect(entry.fitAddon).not.toBeNull();
    expect(oldTerm.disposed).toBe(true);
    expect(oldInputDispose).toHaveBeenCalled();
    expect(entry.writePipeline).not.toBe(oldPipeline);
    expect(entry.inputController).not.toBeNull();
    expect(setupFileLinks).toHaveBeenCalledExactlyOnceWith(entry.term);
    expect(inputMocks.setupTerminalInput).toHaveBeenLastCalledWith({
      term: entry.term,
      sendInput: bindings.sendInput,
    });
    // ② 会话身份与所有权原样（进程继续跑）
    expect(entry.sessionId).toBe('s1');
    expect(entry.attached).toBe(true);
    // 接线留在条目上：再次 stall 时还能原样复用
    expect(entry.bindings).toBe(bindings);
    // ③ 新模拟器沿用原网格
    expect(entry.term.cols).toBe(100);
    expect(entry.term.rows).toBe(30);
    // ④ 输出走新终端
    entry.writePipeline?.write(new Uint8Array([1]).buffer);
    expect(entry.term.write).toHaveBeenCalledTimes(1);
    expect(oldTerm.write).not.toHaveBeenCalled();
    // ⑤ 请 TUI 按原网格整屏重绘，并通知视图重挂
    expect(repaintCalls()).toEqual([
      ['repaint_terminal_session', { sessionId: 's1', cols: 100, rows: 30 }],
    ]);
    expect(onSwapped).toHaveBeenCalledTimes(1);
  });

  it('期间条目已被销毁 / 替换：丢弃新模拟器，原条目一个字段都不动', async () => {
    const { entry, oldInputDispose } = await makeBoundEntry({ cols: 100, rows: 30 });
    const oldTerm = entry.term;
    const oldPipeline = entry.writePipeline;
    const inputCalls = inputMocks.setupTerminalInput.mock.calls.length;
    const onSwapped = vi.fn();

    const rebuilt = await rebuildTerminalEmulator(entry, () => false, DEPS, onSwapped);

    expect(rebuilt).toBe(false);
    expect(entry.term).toBe(oldTerm);
    expect(oldTerm.disposed).toBe(false);
    expect(entry.writePipeline).toBe(oldPipeline);
    expect(oldInputDispose).not.toHaveBeenCalled();
    expect(inputMocks.setupTerminalInput.mock.calls).toHaveLength(inputCalls);
    // 刚建出来的那个模拟器不许泄漏
    expect(xtermMocks.created.at(-1)?.disposed).toBe(true);
    expect(repaintCalls()).toHaveLength(0);
    expect(onSwapped).not.toHaveBeenCalled();
  });

  it('会话还没建好（没有接线）就 stall：没有可重建的东西', async () => {
    const emulator = await createTerminalEmulator({ ...DEPS });
    if (!emulator) throw new Error('emulator missing');
    const entry: CacheEntry = {
      ...emulator,
      sessionId: null,
      unlisten: null,
      inputController: null,
    };

    const rebuilt = await rebuildTerminalEmulator(entry, () => true, DEPS);

    expect(rebuilt).toBe(false);
    expect(entry.term).toBe(emulator.term);
    expect(emulator.term.disposed).toBe(false);
  });
});
