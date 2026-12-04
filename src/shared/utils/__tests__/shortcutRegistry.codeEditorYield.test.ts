/**
 * C3：macOS 上焦点在代码编辑器内时，Option+←/→ 让位给 CodeMirror 的原生按词移动。
 * 终端、普通输入框、Win/Linux 均不受影响。
 */
import { describe, expect, it } from 'vitest';

import { getShortcutAction, shouldYieldToCodeEditor } from '@/shared/utils/shortcutRegistry';

function eventFrom(el: Element): Pick<KeyboardEvent, 'target'> {
  return { target: el };
}

describe('shouldYieldToCodeEditor（C3）', () => {
  it('macOS + prevTab/nextTab + 焦点在 .cm-editor 内 → 让位', () => {
    const editor = document.createElement('div');
    editor.className = 'cm-editor';
    const inner = document.createElement('div');
    editor.appendChild(inner);
    document.body.appendChild(editor);

    expect(shouldYieldToCodeEditor(getShortcutAction('prevTab'), eventFrom(inner), true)).toBe(
      true,
    );
    expect(shouldYieldToCodeEditor(getShortcutAction('nextTab'), eventFrom(inner), true)).toBe(
      true,
    );

    editor.remove();
  });

  it('焦点不在编辑器（终端 / 普通输入框）→ 不让位', () => {
    const input = document.createElement('input');
    document.body.appendChild(input);
    expect(shouldYieldToCodeEditor(getShortcutAction('prevTab'), eventFrom(input), true)).toBe(
      false,
    );
    input.remove();
  });

  it('非 macOS → 永不让位（Win/Linux 的按词移动是 Ctrl+←/→）', () => {
    const editor = document.createElement('div');
    editor.className = 'cm-editor';
    const inner = document.createElement('span');
    editor.appendChild(inner);
    document.body.appendChild(editor);

    expect(shouldYieldToCodeEditor(getShortcutAction('prevTab'), eventFrom(inner), false)).toBe(
      false,
    );
    editor.remove();
  });

  it('未声明 yieldToCodeEditorOnMac 的动作不受影响', () => {
    const editor = document.createElement('div');
    editor.className = 'cm-editor';
    const inner = document.createElement('span');
    editor.appendChild(inner);
    document.body.appendChild(editor);

    expect(shouldYieldToCodeEditor(getShortcutAction('closeTab'), eventFrom(inner), true)).toBe(
      false,
    );
    editor.remove();
  });
});
