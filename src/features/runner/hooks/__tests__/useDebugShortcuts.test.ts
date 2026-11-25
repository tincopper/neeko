// @vitest-environment jsdom
import { renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const platform = vi.hoisted(() => ({ isMac: false }));
vi.mock('@/shared/utils/platform', () => ({
  get IS_MACOS() {
    return platform.isMac;
  },
  IS_WINDOWS: true,
}));

const configState = vi.hoisted(() => ({ shortcuts: {} as Record<string, string> }));
vi.mock('@/shared/contexts/AppContext', () => ({
  useAppContext: () => ({ config: { shortcuts: configState.shortcuts } }),
}));

import { useDebugShortcuts, useDebugShortcutHints } from '../useDebugShortcuts';

function press(code: string, mods: { ctrl?: boolean; shift?: boolean; alt?: boolean } = {}) {
  const e = new KeyboardEvent('keydown', {
    code,
    ctrlKey: mods.ctrl ?? false,
    shiftKey: mods.shift ?? false,
    altKey: mods.alt ?? false,
    bubbles: true,
    cancelable: true,
  });
  window.dispatchEvent(e);
  return e;
}

function makeHandlers() {
  return {
    continue: vi.fn(),
    pause: vi.fn(),
    stop: vi.fn(),
    next: vi.fn(),
    stepIn: vi.fn(),
    stepOut: vi.fn(),
    rerun: vi.fn(),
  };
}

const ALL_RUNNABLE = () => true;

beforeEach(() => {
  platform.isMac = false;
  document.body.innerHTML = '';
  configState.shortcuts = {};
});

describe('useDebugShortcuts — 面板级门控', () => {
  /**
   * 回归：`enabled=false` 必须**不注册监听**，而不是注册了再 return。
   * 后者会在面板关闭后留下处理器，表现为「看不见的面板被 F5 触发」。
   */
  it('enabled=false 时不响应任何快捷键', () => {
    const handlers = makeHandlers();
    renderHook(() => useDebugShortcuts({ enabled: false, canRun: ALL_RUNNABLE, handlers }));

    press('F9');
    press('F8');
    press('F7');

    expect(handlers.continue).not.toHaveBeenCalled();
    expect(handlers.next).not.toHaveBeenCalled();
    expect(handlers.stepIn).not.toHaveBeenCalled();
  });

  it('enabled=true 时按 F9 触发 continue（IDEA Resume）', () => {
    const handlers = makeHandlers();
    renderHook(() => useDebugShortcuts({ enabled: true, canRun: ALL_RUNNABLE, handlers }));

    press('F9');
    expect(handlers.continue).toHaveBeenCalledTimes(1);
  });

  it('七个动作各自映射到正确 handler', () => {
    const handlers = makeHandlers();
    renderHook(() => useDebugShortcuts({ enabled: true, canRun: ALL_RUNNABLE, handlers }));

    press('F6'); // pause
    press('F2', { ctrl: true }); // stop
    press('F8'); // step over
    press('F7'); // step into
    press('F8', { shift: true }); // step out
    press('F5', { ctrl: true }); // rerun

    expect(handlers.pause).toHaveBeenCalledTimes(1);
    expect(handlers.stop).toHaveBeenCalledTimes(1);
    expect(handlers.next).toHaveBeenCalledTimes(1);
    expect(handlers.stepIn).toHaveBeenCalledTimes(1);
    expect(handlers.stepOut).toHaveBeenCalledTimes(1);
    expect(handlers.rerun).toHaveBeenCalledTimes(1);
  });
});

describe('useDebugShortcuts — 焦点与浮层门控', () => {
  it('焦点在输入控件时不响应', () => {
    const handlers = makeHandlers();
    renderHook(() => useDebugShortcuts({ enabled: true, canRun: ALL_RUNNABLE, handlers }));

    for (const tag of ['input', 'textarea', 'select']) {
      const el = document.createElement(tag);
      document.body.appendChild(el);
      el.dispatchEvent(
        new KeyboardEvent('keydown', { code: 'F9', bubbles: true, cancelable: true }),
      );
    }
    expect(handlers.continue).not.toHaveBeenCalled();
  });

  it('contentEditable 焦点时不响应', () => {
    const handlers = makeHandlers();
    renderHook(() => useDebugShortcuts({ enabled: true, canRun: ALL_RUNNABLE, handlers }));

    const el = document.createElement('div');
    el.setAttribute('contenteditable', 'true');
    // jsdom 不实现 isContentEditable，需显式定义
    Object.defineProperty(el, 'isContentEditable', { value: true });
    document.body.appendChild(el);
    el.dispatchEvent(new KeyboardEvent('keydown', { code: 'F9', bubbles: true, cancelable: true }));

    expect(handlers.continue).not.toHaveBeenCalled();
  });

  it('有 modal / settings / quick-open 时不响应', () => {
    const handlers = makeHandlers();
    renderHook(() => useDebugShortcuts({ enabled: true, canRun: ALL_RUNNABLE, handlers }));

    for (const attr of ['data-modal', 'data-settings-view', 'data-quick-open']) {
      document.body.innerHTML = `<div ${attr}></div>`;
      press('F9');
    }
    expect(handlers.continue).not.toHaveBeenCalled();
  });
});

describe('useDebugShortcuts — canRun 决定是否吞键', () => {
  /**
   * 回归：动作不可执行时必须**不** `preventDefault`，让默认行为继续。
   * 「按键被吃掉但什么都没发生」是比「无反应」更糟的体验。
   */
  it('canRun=false 时不调 handler 且不 preventDefault', () => {
    const handlers = makeHandlers();
    renderHook(() => useDebugShortcuts({ enabled: true, canRun: () => false, handlers }));

    const e = press('F8');
    expect(handlers.next).not.toHaveBeenCalled();
    expect(e.defaultPrevented).toBe(false);
  });

  it('canRun=true 时调 handler 且 preventDefault', () => {
    const handlers = makeHandlers();
    renderHook(() => useDebugShortcuts({ enabled: true, canRun: ALL_RUNNABLE, handlers }));

    const e = press('F8');
    expect(handlers.next).toHaveBeenCalledTimes(1);
    expect(e.defaultPrevented).toBe(true);
  });

  it('canRun 按动作分别判定（未停住时 F8 不响应、F9 响应）', () => {
    const handlers = makeHandlers();
    const canRun = (action: string) => action === 'continue';
    renderHook(() => useDebugShortcuts({ enabled: true, canRun, handlers }));

    press('F8');
    expect(handlers.next).not.toHaveBeenCalled();

    press('F9');
    expect(handlers.continue).toHaveBeenCalledTimes(1);
  });
});

describe('useDebugShortcuts — 用户改绑', () => {
  it('改绑后触发新键位，旧键位不再触发', () => {
    configState.shortcuts = { debugContinue: 'Ctrl+F8' };
    const handlers = makeHandlers();
    renderHook(() => useDebugShortcuts({ enabled: true, canRun: ALL_RUNNABLE, handlers }));

    press('F9');
    expect(handlers.continue).not.toHaveBeenCalled();

    press('F8', { ctrl: true });
    expect(handlers.continue).toHaveBeenCalledTimes(1);
  });

  it('Unbound（空串）不触发', () => {
    configState.shortcuts = { debugStepOver: 'Unbound' };
    const handlers = makeHandlers();
    renderHook(() => useDebugShortcuts({ enabled: true, canRun: ALL_RUNNABLE, handlers }));

    press('F8');
    expect(handlers.next).not.toHaveBeenCalled();
  });
});

describe('useDebugShortcutHints — 平台化提示', () => {
  it('Windows 输出 Ctrl/Shift 形态（IDEA 键位）', () => {
    platform.isMac = false;
    const { result } = renderHook(() => useDebugShortcutHints());
    expect(result.current.continue).toBe('F9');
    expect(result.current.next).toBe('F8');
    expect(result.current.stop).toBe('Ctrl+F2');
    expect(result.current.rerun).toBe('Ctrl+F5');
  });

  it('macOS 输出 ⌘/⇧ 形态（IDEA 键位）', () => {
    platform.isMac = true;
    const { result } = renderHook(() => useDebugShortcutHints());
    expect(result.current.continue).toBe('F9');
    expect(result.current.stop).toBe('⌘F2');
    expect(result.current.rerun).toBe('⌘F5');
    expect(result.current.stepOut).toBe('⇧F8');
  });
});

describe('canRunDebugAction — 与工具栏 disabled 同源', () => {
  /**
   * 这是「按钮灰着但按键能触发」的唯一防线：`DebugToolbar` 的 `disabled` 与
   * `useDebugShortcuts` 的 `canRun` 都走这一个函数。
   */
  it('停住时：继续与三个单步可执行，暂停不可执行', async () => {
    const { canRunDebugAction } = await import('../useDebugPanelShortcuts');
    const a = { live: true, isStopped: true, isRunning: false, canRerun: false };
    expect(canRunDebugAction('continue', a)).toBe(true);
    expect(canRunDebugAction('next', a)).toBe(true);
    expect(canRunDebugAction('stepIn', a)).toBe(true);
    expect(canRunDebugAction('stepOut', a)).toBe(true);
    expect(canRunDebugAction('pause', a)).toBe(false);
    expect(canRunDebugAction('stop', a)).toBe(true);
  });

  it('运行中：暂停可执行，单步不可执行', async () => {
    const { canRunDebugAction } = await import('../useDebugPanelShortcuts');
    const a = { live: true, isStopped: false, isRunning: true, canRerun: false };
    expect(canRunDebugAction('pause', a)).toBe(true);
    expect(canRunDebugAction('next', a)).toBe(false);
    expect(canRunDebugAction('continue', a)).toBe(false);
  });

  it('终态会话：全部不可执行（live=false）', async () => {
    const { canRunDebugAction } = await import('../useDebugPanelShortcuts');
    const a = { live: false, isStopped: false, isRunning: false, canRerun: false };
    for (const action of [
      'continue',
      'pause',
      'stop',
      'next',
      'stepIn',
      'stepOut',
      'rerun',
    ] as const) {
      expect(canRunDebugAction(action, a)).toBe(false);
    }
  });

  it('rerun 只由 canRerun 决定', async () => {
    const { canRunDebugAction } = await import('../useDebugPanelShortcuts');
    expect(
      canRunDebugAction('rerun', { live: true, isStopped: false, isRunning: true, canRerun: true }),
    ).toBe(true);
    expect(
      canRunDebugAction('rerun', {
        live: true,
        isStopped: false,
        isRunning: true,
        canRerun: false,
      }),
    ).toBe(false);
  });
});
