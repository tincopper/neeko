import type { PersistedEditorGroup, PersistedEditorSplitLayout } from './types';

/** 布局缺失 / 全空时的退化组：全部落左组、末条前台（保证 tab 一定可达）。 */
export function fallbackPersistedGroup(tabIds: string[]): {
  left: PersistedEditorGroup;
  right: PersistedEditorGroup;
} {
  return {
    left: { tabIds, activeTabId: tabIds[tabIds.length - 1] ?? null },
    right: { tabIds: [], activeTabId: null },
  };
}

export function fallbackPersistedLayout(tabIds: string[]): PersistedEditorSplitLayout {
  return {
    isSplit: false,
    ratio: 0.5,
    activeGroupId: 'left',
    groups: fallbackPersistedGroup(tabIds),
    docked: {
      left: { tabIds: [], activeTabId: null },
      right: { tabIds: [], activeTabId: null },
    },
    pinnedTabIds: [],
    pinnedActiveTabId: null,
    pinnedPanelRatio: 0.35,
  };
}
