import type { EditorSplitLayout } from '@/shared/types';

import { selectActiveTabId } from '../editorTabSelectors';

import { applyPin, ensureLayout, releaseFromPinned } from './layout';
import type { EditorSliceCreator, EditorStoreState } from './types';

export const createPinnedSlice: EditorSliceCreator<
  Pick<EditorStoreState, 'pinTab' | 'unpinTab' | 'unpinTabTo' | 'setPinnedPanelRatio'>
> = (set) => ({
  pinTab: (tabKey, tabId) =>
    set((state) => {
      const projectTabs = state.tabs[tabKey];
      if (!projectTabs) return state;
      if (!projectTabs.tabs.some((t) => t.id === tabId)) return state;

      const layout = ensureLayout(
        state.editorLayout,
        tabKey,
        projectTabs.tabs.map((t) => t.id),
        selectActiveTabId(state, tabKey),
      );

      const newLayout = applyPin(layout, tabId);

      return {
        editorLayout: { ...state.editorLayout, [tabKey]: newLayout },
      };
    }),

  unpinTab: (tabKey, tabId) =>
    set((state) => {
      const layout = state.editorLayout[tabKey];
      if (!layout || !layout.pinnedTabIds.includes(tabId)) return state;

      const { remainingPinned, pinnedActiveTabId } = releaseFromPinned(layout, tabId);
      const leftIds = [tabId, ...layout.groups.left.tabIds.filter((id) => id !== tabId)];

      const newLayout: EditorSplitLayout = {
        ...layout,
        pinnedTabIds: remainingPinned,
        pinnedActiveTabId,
        groups: {
          ...layout.groups,
          left: {
            tabIds: leftIds,
            activeTabId: layout.groups.left.activeTabId ?? tabId,
          },
        },
      };

      return {
        editorLayout: { ...state.editorLayout, [tabKey]: newLayout },
      };
    }),

  unpinTabTo: (tabKey, tabId, groupId, overId) =>
    set((state) => {
      const layout = state.editorLayout[tabKey];
      if (!layout || !layout.pinnedTabIds.includes(tabId)) return state;
      const group = layout.groups[groupId];
      if (!group) return state;

      const { remainingPinned, pinnedActiveTabId } = releaseFromPinned(layout, tabId);
      const targetIds = group.tabIds.filter((id) => id !== tabId);
      const overIndex = overId ? targetIds.indexOf(overId) : -1;
      // 与 reorderTab 的 splice 语义一致：插到 over tab 之前；over 缺失则追加尾部
      targetIds.splice(overIndex === -1 ? targetIds.length : overIndex, 0, tabId);

      const newLayout: EditorSplitLayout = {
        ...layout,
        pinnedTabIds: remainingPinned,
        pinnedActiveTabId,
        groups: {
          ...layout.groups,
          [groupId]: {
            tabIds: targetIds,
            // 拖入的 tab 是用户主动放置，激活它（对齐 VSCode 拖拽行为）
            activeTabId: tabId,
          },
        },
      };

      return {
        editorLayout: { ...state.editorLayout, [tabKey]: newLayout },
      };
    }),

  setPinnedPanelRatio: (tabKey, ratio) =>
    set((state) => {
      const layout = state.editorLayout[tabKey];
      if (!layout) return state;

      const clamped = Math.max(0.1, Math.min(0.75, ratio));
      return {
        editorLayout: {
          ...state.editorLayout,
          [tabKey]: { ...layout, pinnedPanelRatio: clamped },
        },
      };
    }),
});
