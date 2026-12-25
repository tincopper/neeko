// @vitest-environment node
import { beforeEach, describe, expect, it } from 'vitest';

import type { EditorSplitLayout, Tab } from '@/shared/types';
import { createDefaultEditorLayout } from '@/shared/types/editorGroup';
import { WorkspaceSession } from '@/shared/utils/workspaceRef';

import { useEditorStore } from '../editorStore';

const SPACE = WorkspaceSession.of('p1', null).key;

function makeTab(id: string): Tab {
  return {
    id,
    scope: { kind: 'workspace', session: WorkspaceSession.of('p1', null) },
    title: id,
    data: { kind: 'browser', url: `https://${id}.example`, favicon: undefined },
  };
}

function layoutOf(ids: string[], overrides: Partial<EditorSplitLayout> = {}): EditorSplitLayout {
  const layout = createDefaultEditorLayout();
  layout.groups.left = { tabIds: ids, activeTabId: ids[0] ?? null };
  return { ...layout, ...overrides };
}

function seed(tabs: Tab[], layout?: EditorSplitLayout) {
  useEditorStore.setState({
    tabs: { [SPACE]: { tabs } },
    editorLayout: layout ? { [SPACE]: layout } : {},
  });
}

beforeEach(() => {
  useEditorStore.setState({ tabs: {}, editorLayout: {}, lastTabActivation: null });
});

describe('editorStore.restoreLayout', () => {
  it('只接受注册表中存活的 tab id', () => {
    seed([makeTab('A'), makeTab('B')]);
    useEditorStore.getState().restoreLayout(SPACE, layoutOf(['A', 'ghost', 'B']));

    const layout = useEditorStore.getState().editorLayout[SPACE];
    expect(layout.groups.left.tabIds).toEqual(['A', 'B']);
  });

  it('未被快照覆盖的 tab 落左组（恢复过程中新建的 tab 必须可达）', () => {
    seed([makeTab('A'), makeTab('B'), makeTab('C')]);
    useEditorStore.getState().restoreLayout(SPACE, layoutOf(['A', 'B']));

    const layout = useEditorStore.getState().editorLayout[SPACE];
    expect(layout.groups.left.tabIds).toEqual(['A', 'B', 'C']);
  });

  it('每个 tab id 至多归属一个 surface（G1 单值 surface）', () => {
    seed([makeTab('A'), makeTab('B')]);
    const persisted = layoutOf(['A', 'B']);
    persisted.pinnedTabIds = ['A', 'B'];
    persisted.docked.left = { tabIds: ['A', 'B'], activeTabId: 'B' };

    useEditorStore.getState().restoreLayout(SPACE, persisted);

    const layout = useEditorStore.getState().editorLayout[SPACE];
    // 先到先得：left 先拿 A/B，pinned 与 docked 拿不到
    expect(layout.groups.left.tabIds).toEqual(['A', 'B']);
    expect(layout.pinnedTabIds).toEqual([]);
    expect(layout.docked.left.tabIds).toEqual([]);
  });

  it('左组为空而右组有内容时并回左组（不渲染空 pane）', () => {
    seed([makeTab('A'), makeTab('B')]);
    const persisted = layoutOf([]);
    persisted.isSplit = true;
    persisted.activeGroupId = 'right';
    persisted.groups.right = { tabIds: ['A', 'B'], activeTabId: 'B' };

    useEditorStore.getState().restoreLayout(SPACE, persisted);

    const layout = useEditorStore.getState().editorLayout[SPACE];
    expect(layout.groups.left.tabIds).toEqual(['A', 'B']);
    expect(layout.groups.right.tabIds).toEqual([]);
    expect(layout.isSplit).toBe(false);
  });

  it('失效的激活位回落到该组末条存活 tab', () => {
    seed([makeTab('A'), makeTab('B')]);
    const persisted = layoutOf(['A', 'B']);
    persisted.groups.left.activeTabId = 'ghost';

    useEditorStore.getState().restoreLayout(SPACE, persisted);

    const layout = useEditorStore.getState().editorLayout[SPACE];
    expect(layout.groups.left.activeTabId).toBe('B');
  });

  it('保留 split / 比例 / pinned / dock 归属', () => {
    seed([makeTab('A'), makeTab('B'), makeTab('C'), makeTab('D'), makeTab('E')]);
    const persisted = layoutOf(['A', 'B'], {
      isSplit: true,
      ratio: 0.3,
      activeGroupId: 'right',
      pinnedTabIds: ['C'],
      pinnedActiveTabId: 'C',
      pinnedPanelRatio: 0.4,
    });
    persisted.groups.right = { tabIds: ['D', 'E'], activeTabId: 'E' };
    persisted.docked.right = { tabIds: ['D'], activeTabId: 'D' };

    useEditorStore.getState().restoreLayout(SPACE, persisted);

    const layout = useEditorStore.getState().editorLayout[SPACE];
    expect(layout.isSplit).toBe(true);
    expect(layout.ratio).toBe(0.3);
    expect(layout.activeGroupId).toBe('right');
    expect(layout.groups.right.tabIds).toEqual(['D', 'E']);
    expect(layout.groups.right.activeTabId).toBe('E');
    expect(layout.pinnedTabIds).toEqual(['C']);
    expect(layout.pinnedActiveTabId).toBe('C');
    expect(layout.pinnedPanelRatio).toBe(0.4);
    // D 已归 right 组，docked 不能再认领（G1）
    expect(layout.docked.right.tabIds).toEqual([]);
  });

  it('越界比例回落默认值', () => {
    seed([makeTab('A')]);
    const persisted = layoutOf(['A'], { ratio: 42, pinnedPanelRatio: -1 });

    useEditorStore.getState().restoreLayout(SPACE, persisted);

    const layout = useEditorStore.getState().editorLayout[SPACE];
    expect(layout.ratio).toBe(0.5);
    expect(layout.pinnedPanelRatio).toBe(0.35);
  });

  it('空间没有 tab 时不创建布局', () => {
    seed([]);
    useEditorStore.getState().restoreLayout(SPACE, layoutOf([]));

    expect(useEditorStore.getState().editorLayout[SPACE]).toBeUndefined();
  });

  it('布局等价值不产生新对象（避免无意义订阅通知）', () => {
    const layout = layoutOf(['A', 'B']);
    seed([makeTab('A'), makeTab('B')], layout);
    const before = useEditorStore.getState().editorLayout;

    useEditorStore.getState().restoreLayout(SPACE, layout);

    expect(useEditorStore.getState().editorLayout).toBe(before);
  });

  /**
   * 恢复过程会走 `addTab` / `activateTab`，最后建出来的会话 tab 会留在
   * `lastTabActivation` 上，而 `selectCurrentTabId` **优先**读它 —— 不清掉就会盖过
   * 快照里的前台（用户看到的「当前 tab」和上次不是同一个）。
   *
   * 变异验证：删掉返回里的 `lastTabActivation: null` → 本用例红。
   */
  it('清掉 lastTabActivation，让恢复后的前台只来自布局', () => {
    seed([makeTab('A'), makeTab('B')]);
    useEditorStore.setState({ lastTabActivation: { tabKey: SPACE, tabId: 'B' } });

    useEditorStore.getState().restoreLayout(SPACE, layoutOf(['A', 'B']));

    expect(useEditorStore.getState().lastTabActivation).toBeNull();
    expect(useEditorStore.getState().editorLayout[SPACE].groups.left.activeTabId).toBe('A');
  });
});
