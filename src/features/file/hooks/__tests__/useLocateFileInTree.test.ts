// Feature: "locate current file in the file tree".
//
// The hook reads the currently active editor tab for `tabKey` and exposes a
// **structured** target (workspace / external-fs / external-archive) so the
// Files panel can dispatch to the right tree domain.
import { renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';

import { useEditorStore } from '@/shared/store/editorStore';
import type { Tab } from '@/shared/types';
import { createDefaultEditorLayout } from '@/shared/types/editorGroup';
import { WorkspaceSession } from '@/shared/utils/workspaceRef';

import { useLocateFileInTree } from '../useLocateFileInTree';

/** 测试身份源：项目 id → WorkspaceSession（主仓形态）。 */
function mkSession(projectId: string) {
  return WorkspaceSession.of(projectId, null);
}

function makeFileTab(
  id: string,
  filePath: string,
  externalArchive?: { archivePath: string; entryPath: string },
): Tab {
  return {
    id,
    scope: { kind: 'workspace', session: mkSession('p1') },
    title: filePath,
    data: {
      kind: 'file',
      filePath,
      fileName: filePath.split('/').pop() ?? filePath,
      content: '',
      isDirty: false,
      ...(externalArchive ? { externalArchive } : {}),
    },
  };
}

function makeTerminalTab(id: string): Tab {
  return {
    id,
    scope: { kind: 'workspace', session: mkSession('p1') },
    title: id,
    data: { kind: 'terminal', agentId: null },
  };
}

/** Seed one tab space at `tabKey` with a layout whose left group holds the tab
 *  and makes it foreground — 前台由布局派生（`selectActiveTabId`），夹具必须 seed layout。 */
function seedActive(tabKey: string, tab: Tab): void {
  const layout = createDefaultEditorLayout();
  layout.groups.left.tabIds = [tab.id];
  layout.groups.left.activeTabId = tab.id;
  useEditorStore.setState({
    tabs: { [tabKey]: { tabs: [tab] } },
    editorLayout: { [tabKey]: layout },
  });
}

describe('useLocateFileInTree', () => {
  beforeEach(() => {
    useEditorStore.setState({ tabs: {}, editorLayout: {} });
  });

  it('工作区内相对路径 → workspace 目标', () => {
    seedActive('p1', makeFileTab('t1', 'src/hooks/useFilePanelState.ts'));

    const { result } = renderHook(() => useLocateFileInTree('p1'));
    expect(result.current.canLocateFile).toBe(true);
    expect(result.current.target).toEqual({
      kind: 'workspace',
      path: 'src/hooks/useFilePanelState.ts',
    });
  });

  it('canonical 绝对路径且在 root 下 → 剥根成 workspace 相对路径', () => {
    seedActive('p1', makeFileTab('t1', '/repo/src/hooks/useFilePanelState.ts'));

    const { result } = renderHook(() => useLocateFileInTree('p1', '/repo'));
    expect(result.current.target).toEqual({
      kind: 'workspace',
      path: 'src/hooks/useFilePanelState.ts',
    });
  });

  it('绝对路径不在 root 下 → external-fs 目标（不再原样塞进工作区）', () => {
    seedActive('p1', makeFileTab('t1', '/other/src/a.ts'));

    const { result } = renderHook(() => useLocateFileInTree('p1', '/repo'));
    expect(result.current.target).toEqual({
      kind: 'external-fs',
      path: '/other/src/a.ts',
      languageId: 'typescript',
    });
  });

  it('相对路径 + root 提供 → 仍归为 workspace（不被误判外部）', () => {
    seedActive('p1', makeFileTab('t1', 'src/a.ts'));

    const { result } = renderHook(() => useLocateFileInTree('p1', '/repo'));
    expect(result.current.target).toEqual({ kind: 'workspace', path: 'src/a.ts' });
  });

  it('root 未提供 → 绝对路径归为 external-fs', () => {
    seedActive('p1', makeFileTab('t1', '/repo/src/a.ts'));

    const { result } = renderHook(() => useLocateFileInTree('p1'));
    expect(result.current.target).toEqual({
      kind: 'external-fs',
      path: '/repo/src/a.ts',
      languageId: 'typescript',
    });
  });

  it('归档叶子（显式 locator）→ external-archive 目标', () => {
    seedActive(
      'p1',
      makeFileTab('t1', 'jdt:/java.base/java/lang/String.java', {
        archivePath: '/jdk/lib/src.zip',
        entryPath: 'java.base/java/lang/String.java',
      }),
    );

    const { result } = renderHook(() => useLocateFileInTree('p1', '/repo'));
    expect(result.current.target).toEqual({
      kind: 'external-archive',
      archivePath: '/jdk/lib/src.zip',
      entryPath: 'java.base/java/lang/String.java',
      languageId: 'java',
    });
  });

  it('无 locator 的 jdt:/ 展示页 → null（不从展示身份猜归档）', () => {
    seedActive('p1', makeFileTab('t1', 'jdt:/java.base/java/lang/String.java'));

    const { result } = renderHook(() => useLocateFileInTree('p1', '/repo'));
    expect(result.current.canLocateFile).toBe(false);
    expect(result.current.target).toBeNull();
  });

  it('active terminal tab → canLocate false, target null', () => {
    seedActive('p1', makeTerminalTab('t1'));

    const { result } = renderHook(() => useLocateFileInTree('p1'));
    expect(result.current.canLocateFile).toBe(false);
    expect(result.current.target).toBeNull();
  });

  it('no tabs for tabKey → canLocate false', () => {
    const { result } = renderHook(() => useLocateFileInTree('p1'));
    expect(result.current.canLocateFile).toBe(false);
    expect(result.current.target).toBeNull();
  });
});
