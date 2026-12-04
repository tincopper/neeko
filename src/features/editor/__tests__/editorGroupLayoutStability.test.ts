/**
 * C1：`useEditorGroupLayout` 的布局派生只依赖 tab **身份集合**，不依赖 tab 内容。
 *
 * 背景：编辑器每键把内容写回 store（C2 后降为空闲回写），tab 对象因此被替换；若布局
 * memo 依赖 `allTabs` 数组，每次按键都会重算 heal/fallback 并把新 `layout` 传给下游
 * （Pane / TabBar），造成编辑器外的大面积重渲。本用例把「内容变化 ⇒ layout 引用不变」
 * 钉住。
 */
import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';

import { useEditorGroupLayout } from '@/features/editor/hooks/useEditorGroupLayout';
import { useEditorStore } from '@/shared/store/editorStore';
import type { EditorSplitLayout, ProjectTabs, Tab } from '@/shared/types';
import { createDefaultEditorLayout } from '@/shared/types/editorGroup';

const TAB_KEY = 'p1';

function fileTab(id: string, content: string): Tab {
  return {
    id,
    scope: { kind: 'app' },
    title: id,
    data: {
      kind: 'file',
      filePath: `/repo/${id}.ts`,
      fileName: `${id}.ts`,
      content: { content, is_binary: false, size: content.length },
      isDirty: false,
    },
  };
}

function seed(tabs: Tab[]): void {
  const layout: EditorSplitLayout = createDefaultEditorLayout();
  layout.groups.left = { tabIds: tabs.map((t) => t.id), activeTabId: tabs[0]?.id ?? null };
  const projectTabs: ProjectTabs = { tabs };
  useEditorStore.setState({
    tabs: { [TAB_KEY]: projectTabs },
    editorLayout: { [TAB_KEY]: layout },
  });
}

beforeEach(() => {
  useEditorStore.setState({ tabs: {}, editorLayout: {} });
});

describe('useEditorGroupLayout — 内容变化不重算布局（C1）', () => {
  it('只替换 tab 内容 ⇒ 返回的 layout 引用不变', () => {
    seed([fileTab('a', 'const a = 1;'), fileTab('b', 'const b = 2;')]);
    const { result } = renderHook(() => useEditorGroupLayout(TAB_KEY));
    const firstLayout = result.current.layout;

    act(() => {
      useEditorStore.setState({
        tabs: {
          [TAB_KEY]: {
            tabs: [fileTab('a', 'const a = 42;'), fileTab('b', 'const b = 2;')],
          },
        },
      });
    });

    expect(result.current.layout).toBe(firstLayout);
  });

  it('增删 tab ⇒ layout 重算并反映新的 id 集合', () => {
    seed([fileTab('a', 'x')]);
    const { result } = renderHook(() => useEditorGroupLayout(TAB_KEY));

    act(() => {
      // 真实新增 tab 会同时更新注册表与布局（顺序权威在 layout）
      const layout = createDefaultEditorLayout();
      layout.groups.left = { tabIds: ['a', 'b'], activeTabId: 'a' };
      useEditorStore.setState({
        tabs: { [TAB_KEY]: { tabs: [fileTab('a', 'x'), fileTab('b', 'y')] } },
        editorLayout: { [TAB_KEY]: layout },
      });
    });

    expect(result.current.layout.groups.left.tabIds).toEqual(['a', 'b']);
  });

  it('激活 tab 切换（layout 变化）⇒ 新 layout 引用', () => {
    seed([fileTab('a', 'x'), fileTab('b', 'y')]);
    const { result } = renderHook(() => useEditorGroupLayout(TAB_KEY));
    const firstLayout = result.current.layout;

    act(() => {
      useEditorStore.getState().activateTab(TAB_KEY, 'b');
    });

    expect(result.current.layout).not.toBe(firstLayout);
    expect(result.current.layout.groups.left.activeTabId).toBe('b');
  });
});
