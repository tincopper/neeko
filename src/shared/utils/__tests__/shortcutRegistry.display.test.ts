// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * `formatBindingForDisplay` —— **给人看的**平台化快捷键文本。
 *
 * 与 `formatBinding` 的分工必须钉死：
 * - `formatBinding`：内部 chord 语言（`Ctrl+Alt+Left`），设置面板录制器回写用，**冻结**；
 * - `formatBindingForDisplay`：按当前平台渲染（macOS `⌘⌥⇧⌃` 无分隔符）。
 *
 * 改造 `formatBinding` 让它兼职显示，会静默破坏改绑流程（录制器读回来的是 `⌘`，写不进 chord）。
 */
const platform = vi.hoisted(() => ({ isMac: false }));

vi.mock('../platform', () => ({
  get IS_MACOS() {
    return platform.isMac;
  },
  IS_WINDOWS: true,
}));

import { formatBinding, formatBindingForDisplay } from '../shortcutRegistry';

describe('formatBindingForDisplay — Windows / Linux', () => {
  beforeEach(() => {
    platform.isMac = false;
  });

  it('单键原样输出', () => {
    expect(formatBindingForDisplay('F5')).toBe('F5');
  });

  it('Shift 用 + 连接', () => {
    expect(formatBindingForDisplay('Shift+F5')).toBe('Shift+F5');
  });

  it('多修饰键保持 Ctrl → Alt → Shift 顺序', () => {
    expect(formatBindingForDisplay('Ctrl+Shift+F5')).toBe('Ctrl+Shift+F5');
    expect(formatBindingForDisplay('Shift+Ctrl+F5')).toBe('Ctrl+Shift+F5');
    expect(formatBindingForDisplay('Ctrl+Alt+Left')).toBe('Ctrl+Alt+Left');
  });

  it('显式 Meta 原样保留（非 macOS 不是主修饰键）', () => {
    expect(formatBindingForDisplay('Meta+F5')).toBe('Meta+F5');
  });

  it('范围绑定保留 [1-9]', () => {
    expect(formatBindingForDisplay('Ctrl+[1-9]')).toBe('Ctrl+[1-9]');
  });

  it('空 / Unbound 返回空串', () => {
    expect(formatBindingForDisplay('')).toBe('');
    expect(formatBindingForDisplay('   ')).toBe('');
  });
});

describe('formatBindingForDisplay — macOS', () => {
  beforeEach(() => {
    platform.isMac = true;
  });

  it('无修饰键时原样输出', () => {
    expect(formatBindingForDisplay('F5')).toBe('F5');
  });

  it('Shift 用 ⇧ 且无分隔符', () => {
    expect(formatBindingForDisplay('Shift+F5')).toBe('⇧F5');
  });

  it('chord 里的 Ctrl 显示为 ⌘（主修饰键）', () => {
    // ⇧ 在 ⌘ 之前 —— 与 Xcode / VS Code 的菜单渲染一致（HIG 顺序 ⌃⌥⇧⌘）。
    expect(formatBindingForDisplay('Ctrl+Shift+F5')).toBe('⇧⌘F5');
  });

  it('Alt 显示为 ⌥，方向键显示为箭头', () => {
    expect(formatBindingForDisplay('Alt+Left')).toBe('⌥←');
    expect(formatBindingForDisplay('Ctrl+Alt+Left')).toBe('⌥⌘←');
  });

  it('显式 Meta 在 macOS 是次修饰键 ⌃', () => {
    expect(formatBindingForDisplay('Meta+F5')).toBe('⌃F5');
  });

  it('修饰键顺序固定为 ⌃⌥⇧⌘（Apple HIG）', () => {
    expect(formatBindingForDisplay('Shift+Ctrl+Alt+F5')).toBe('⌥⇧⌘F5');
  });

  it('范围绑定保留 [1-9]', () => {
    expect(formatBindingForDisplay('Ctrl+[1-9]')).toBe('⌘[1-9]');
  });

  it('空 / Unbound 返回空串', () => {
    expect(formatBindingForDisplay('')).toBe('');
  });
});

describe('formatBinding — 冻结契约', () => {
  /**
   * 回归钉子：`formatBinding` 是设置面板录制器的回写格式。它输出的是 chord 语言，
   * **不随平台变化** —— 一旦有人把它改成平台化显示，改绑会静默写坏。
   */
  it('两种平台下输出完全一致（不随平台变化）', () => {
    const parsed = { code: 'F5', ctrl: true, alt: false, shift: true, meta: false };
    platform.isMac = false;
    const win = formatBinding(parsed);
    platform.isMac = true;
    const mac = formatBinding(parsed);
    expect(win).toBe('Ctrl+Shift+F5');
    expect(mac).toBe('Ctrl+Shift+F5');
  });
});

describe('Debug 动作注册', () => {
  it('7 个 debug 动作都已注册且 category 为 debug', async () => {
    platform.isMac = false;
    const { SHORTCUT_ACTIONS, SHORTCUT_CATEGORIES } = await import('../shortcutRegistry');
    const debug = SHORTCUT_ACTIONS.filter((a) => a.category === 'debug');
    expect(debug.map((a) => a.id).sort()).toEqual([
      'debugContinue',
      'debugPause',
      'debugRerun',
      'debugStepInto',
      'debugStepOut',
      'debugStepOver',
      'debugStop',
    ]);
    expect(SHORTCUT_CATEGORIES.some((c) => c.id === 'debug')).toBe(true);
  });

  /**
   * 默认值取 **IDEA** 键位（与仓库其它默认值同源），不是 VS Code 的。
   * 两套键位完整对照：
   * | 动作 | IDEA | VS Code |
   * | Resume | F9 | F5 |
   * | Step Over | F8 | F10 |
   * | Step Into | F7 | F11 |
   * | Step Out | Shift+F8 | Shift+F11 |
   * | Stop | Ctrl+F2 | Shift+F5 |
   * | Rerun | Ctrl+F5 | Ctrl+Shift+F5 |
   */
  it('默认键位符合 IntelliJ IDEA 调试键位', async () => {
    const { getShortcutAction } = await import('../shortcutRegistry');
    expect(getShortcutAction('debugContinue')?.defaultBinding).toBe('F9');
    expect(getShortcutAction('debugStepOver')?.defaultBinding).toBe('F8');
    expect(getShortcutAction('debugStepInto')?.defaultBinding).toBe('F7');
    expect(getShortcutAction('debugStepOut')?.defaultBinding).toBe('Shift+F8');
    expect(getShortcutAction('debugStop')?.defaultBinding).toBe('Ctrl+F2');
    expect(getShortcutAction('debugRerun')?.defaultBinding).toBe('Ctrl+F5');
    // IDEA 的 Pause 无默认键位，沿用 VS Code 的 F6。
    expect(getShortcutAction('debugPause')?.defaultBinding).toBe('F6');
  });

  it('默认键位之间无冲突', async () => {
    const { SHORTCUT_ACTIONS, findConflicts } = await import('../shortcutRegistry');
    const defaults = Object.fromEntries(SHORTCUT_ACTIONS.map((a) => [a.id, a.defaultBinding]));
    const conflicts = findConflicts(defaults);
    const debugIds = new Set(
      SHORTCUT_ACTIONS.filter((a) => a.category === 'debug').map((a) => a.id),
    );
    const involvingDebug = conflicts.filter((c) => c.actions.some((id) => debugIds.has(id)));
    expect(involvingDebug).toEqual([]);
  });
});
