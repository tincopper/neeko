/**
 * FileViewer T4：只挂载活动 tab 的 FileEditor（非活动 tab 不持有 EditorView），
 * 并在 tab 关闭时清理 EditorState 缓存。
 */
import { EditorState } from '@codemirror/state';
import { act, render, screen } from '@testing-library/react';
import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  __resetEditorStateCacheForTest,
  peekEditorState,
  saveEditorState,
} from '@/features/editor/utils/editorStateCache';
import { useEditorStore } from '@/shared/store/editorStore';
import type { Tab } from '@/shared/types';

const activeTabRef = { current: 't1' };

vi.mock('@/shared/contexts', () => ({
  useEditorContext: () => ({ activeTabId: activeTabRef.current }),
}));

vi.mock('@/shared/contexts/AppContext', () => ({
  useAppContext: () => ({
    config: {
      theme: 'dark',
      fontFamily: 'mono',
      monoFontFamily: 'mono',
      editorFontSize: 13,
      editorGitChangeHighlight: false,
      lsp: { hierarchyGutter: true },
    },
  }),
}));

vi.mock('@/shared/store/projectStore', () => ({
  useProjectStore: (selector: (s: unknown) => unknown) =>
    selector({
      activeProjectId: 'p1',
      activeProject: { id: 'p1', path: '/repo' },
    }),
}));

vi.mock('@/shared/store/workspaceStore', () => ({
  useActiveCheckoutPath: () => null,
  useActiveWorkspaceKey: () => 'p1',
}));

vi.mock('../../FileActionsContext', () => ({
  useFileActionsContext: () => ({ onFileSave: vi.fn() }),
}));

vi.mock('../FileEditor', () => ({
  default: (props: { tabId: string; tab?: { virtualUri?: string } }) => (
    <div data-testid={`editor-${props.tabId}`} data-virtual-uri={props.tab?.virtualUri} />
  ),
}));

import FileViewer from '../FileViewer';

const session = { key: 'p1', projectId: 'p1', worktreePath: null } as never;

function makeFileTab(id: string): Tab {
  return {
    id,
    scope: { kind: 'workspace', session } as never,
    title: `${id}.ts`,
    data: {
      kind: 'file',
      filePath: `/repo/${id}.ts`,
      fileName: `${id}.ts`,
      content: { path: `/repo/${id}.ts`, content: '', size: 0, is_binary: false },
      isDirty: false,
    },
  } as Tab;
}

function setTabs(tabs: Tab[]): void {
  useEditorStore.setState({ tabs: { p1: { tabs, activeTabId: tabs[0]?.id ?? null } } } as never);
}

beforeEach(() => {
  __resetEditorStateCacheForTest();
  useEditorStore.setState({ tabs: {}, editorLayout: {} } as never);
});

describe('FileViewer — T4 非活动 tab 不常驻 EditorView', () => {
  it('多个 file tab 只渲染活动 tab 的 FileEditor', () => {
    setTabs([makeFileTab('t1'), makeFileTab('t2')]);
    activeTabRef.current = 't1';
    const { rerender } = render(<FileViewer />);
    expect(screen.getByTestId('editor-t1')).toBeInTheDocument();
    expect(screen.queryByTestId('editor-t2')).not.toBeInTheDocument();

    act(() => {
      activeTabRef.current = 't2';
      setTabs([makeFileTab('t1'), makeFileTab('t2')]);
    });
    rerender(<FileViewer />);
    expect(screen.queryByTestId('editor-t1')).not.toBeInTheDocument();
    expect(screen.getByTestId('editor-t2')).toBeInTheDocument();
  });

  it('关闭 tab 时清理其 EditorState 缓存（保留仍打开的 tab）', () => {
    setTabs([makeFileTab('t1'), makeFileTab('t2')]);
    activeTabRef.current = 't1';
    saveEditorState('p1', 't1', EditorState.create({ doc: 'a' }), 0);
    saveEditorState('p1', 't2', EditorState.create({ doc: 'b' }), 0);

    const { rerender } = render(<FileViewer />);
    expect(peekEditorState('p1', 't1')).toBeDefined();
    expect(peekEditorState('p1', 't2')).toBeDefined();

    // 关闭 t2：从 store 移除后 prune 清掉 t2 缓存
    act(() => {
      setTabs([makeFileTab('t1')]);
    });
    rerender(<FileViewer />);
    expect(peekEditorState('p1', 't1')).toBeDefined();
    expect(peekEditorState('p1', 't2')).toBeUndefined();
  });

  it('透传 FileTabData.virtualUri 给 FileEditor（JDT 原始文档 uri 不丢）', () => {
    const tab = makeFileTab('t1');
    tab.data.virtualUri = 'jdt://contents/java.base/java.lang/String.class?=q';
    setTabs([tab]);
    activeTabRef.current = 't1';

    render(<FileViewer />);

    expect(screen.getByTestId('editor-t1')).toHaveAttribute(
      'data-virtual-uri',
      'jdt://contents/java.base/java.lang/String.class?=q',
    );
  });
});
