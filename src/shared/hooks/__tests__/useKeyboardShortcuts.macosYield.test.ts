/**
 * C3：macOS 上 Option+←/→ 让位给代码编辑器的**真实接线**。
 *
 * `shortcutRegistry.codeEditorYield.test.ts` 只测了纯函数（显式传入 isMac）；
 * 本文件 mock `IS_MACOS=true` 后走 `useKeyboardShortcuts`，锁定：
 * - `.cm-editor` 内不切 tab、不 preventDefault（交给 CodeMirror 原生按词移动）；
 * - 终端（textarea）内仍切 tab（编辑器外不受影响）。
 */
import { renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useKeyboardShortcuts } from '@/shared/hooks/useKeyboardShortcuts';
import { activeTabIdOf, useEditorStore } from '@/shared/store/editorStore';
import { useProjectStore } from '@/shared/store/projectStore';
import type { Tab } from '@/shared/types';
import { createDefaultEditorLayout } from '@/shared/types/editorGroup';
import { WorkspaceSession } from '@/shared/utils/workspaceRef';

vi.mock('@/shared/utils/platform', () => ({ IS_MACOS: true, IS_WINDOWS: false }));

const SESSION = WorkspaceSession.of('p1', null);

function fileTab(id: string): Tab {
  return {
    id,
    scope: { kind: 'workspace', session: SESSION },
    title: id,
    data: {
      kind: 'file',
      filePath: `${id}.ts`,
      fileName: `${id}.ts`,
      content: { path: `${id}.ts`, content: '', size: 0, is_binary: false },
      isDirty: false,
    },
  };
}

function seedTwoTabEditor() {
  const layout = createDefaultEditorLayout();
  layout.groups.left.tabIds = ['t0', 't1'];
  layout.groups.left.activeTabId = 't1';

  useEditorStore.setState({
    tabs: { [SESSION.key]: { tabs: [fileTab('t0'), fileTab('t1')] } },
    editorLayout: { [SESSION.key]: layout },
  });
  useProjectStore.setState({ activeProjectId: 'p1' });
}

function dispatchKeyAt(target: HTMLElement, init: KeyboardEventInit): KeyboardEvent {
  const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init });
  Object.defineProperty(event, 'target', { value: target });
  window.dispatchEvent(event);
  return event;
}

describe('useKeyboardShortcuts — macOS 让位接线（C3）', () => {
  beforeEach(() => {
    seedTwoTabEditor();
  });

  afterEach(() => {
    document.querySelectorAll('.cm-editor').forEach((el) => el.remove());
    document.querySelectorAll('textarea').forEach((el) => el.remove());
  });

  it('.cm-editor 内 Alt+Left 不切 tab，也不拦截默认行为', () => {
    renderHook(() =>
      useKeyboardShortcuts({
        updateWtPath: vi.fn(),
        onCloseTab: vi.fn(),
        shortcuts: {},
        unifiedItems: [],
      }),
    );

    const cm = document.createElement('div');
    cm.className = 'cm-editor';
    const content = document.createElement('div');
    content.className = 'cm-content';
    content.contentEditable = 'true';
    cm.appendChild(content);
    document.body.appendChild(cm);

    const event = dispatchKeyAt(content, { code: 'ArrowLeft', key: 'ArrowLeft', altKey: true });

    expect(activeTabIdOf(SESSION.key)).toBe('t1');
    expect(event.defaultPrevented).toBe(false);
  });

  it('终端（textarea）内 Alt+Left 仍切换到上一个 tab', () => {
    renderHook(() =>
      useKeyboardShortcuts({
        updateWtPath: vi.fn(),
        onCloseTab: vi.fn(),
        shortcuts: {},
        unifiedItems: [],
      }),
    );

    const textarea = document.createElement('textarea');
    document.body.appendChild(textarea);

    dispatchKeyAt(textarea, { code: 'ArrowLeft', key: 'ArrowLeft', altKey: true });

    expect(activeTabIdOf(SESSION.key)).toBe('t0');
  });
});
