// @vitest-environment node
import { describe, expect, it } from 'vitest';

import { GLOBAL_ACTION_IDS } from '@/shared/hooks/useKeyboardShortcuts';

import {
  findConflicts,
  getShortcutAction,
  resolveBindings,
  toCodeMirrorKey,
} from '../shortcutRegistry';

/**
 * 接口 ↔ 实现的键位契约（PRD R7）：IDEA 同键，且必须落在 `editor` 类别、
 * 允许在编辑器（可编辑区）内触发 —— 它们由 CodeMirror keymap 承担，
 * 不是全局 handler（不进 `GLOBAL_ACTION_IDS`）。
 */
describe('shortcutRegistry — 接口 ↔ 实现键位', () => {
  it('Go to Implementation 默认 Ctrl+Alt+B（IDEA 同键）', () => {
    const action = getShortcutAction('gotoImplementation');
    expect(action?.defaultBinding).toBe('Ctrl+Alt+B');
    expect(action?.category).toBe('editor');
    expect(action?.allowInEditable).toBe(true);
  });

  it('Go to Super Method 默认 Ctrl+U（IDEA 同键）', () => {
    const action = getShortcutAction('gotoSuperMethod');
    expect(action?.defaultBinding).toBe('Ctrl+U');
    expect(action?.category).toBe('editor');
    expect(action?.allowInEditable).toBe(true);
  });

  it('Go to Symbol 默认 Ctrl+T（编辑器内）', () => {
    const action = getShortcutAction('gotoSymbol');
    expect(action?.defaultBinding).toBe('Ctrl+T');
    expect(action?.category).toBe('editor');
    expect(action?.allowInEditable).toBe(true);
  });

  it('Go to Symbol 只走编辑器 keymap，不进全局 handler', () => {
    expect(GLOBAL_ACTION_IDS.has('gotoSymbol')).toBe(false);
  });

  it('注册表统一写 Ctrl，CodeMirror 侧映射成 Mod（macOS = ⌘）', () => {
    expect(toCodeMirrorKey('Ctrl+Alt+B')).toBe('Mod-Alt-b');
    expect(toCodeMirrorKey('Ctrl+U')).toBe('Mod-u');
  });

  it('默认绑定与既有键位无冲突', () => {
    const conflicts = findConflicts(resolveBindings(null));
    const involved = conflicts.filter(
      (c) =>
        c.actions.includes('gotoImplementation') ||
        c.actions.includes('gotoSuperMethod') ||
        c.actions.includes('gotoSymbol'),
    );
    expect(involved).toEqual([]);
  });
});
