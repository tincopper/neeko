import type { EditorGroupId, EditorSplitLayout } from '@/shared/types';

import { selectActiveTabId } from '../editorTabSelectors';

import {
  activeLayoutId,
  clampRatio,
  collapseEmptySplit,
  ensureLayout,
  layoutsEqual,
  liveLayoutIds,
  removeTabFromGroup,
} from './layout';
import type { EditorSliceCreator, EditorStoreState } from './types';

function rightSplitLayout(
  layout: EditorSplitLayout,
  tabId: string,
  allowAlreadyRight: boolean,
  keepRightIdsWhenCollapsed: boolean,
): EditorSplitLayout | null {
  if (!allowAlreadyRight && layout.groups.right.tabIds.includes(tabId)) return null;

  const newLeftIds = layout.groups.left.tabIds.filter((id) => id !== tabId);
  const newRightIds =
    !layout.isSplit && !keepRightIdsWhenCollapsed
      ? [tabId]
      : layout.groups.right.tabIds.includes(tabId)
        ? layout.groups.right.tabIds
        : [...layout.groups.right.tabIds, tabId];

  return {
    ...layout,
    isSplit: true,
    activeGroupId: 'right',
    groups: {
      left: {
        ...layout.groups.left,
        tabIds: newLeftIds,
        activeTabId:
          layout.groups.left.activeTabId === tabId
            ? (newLeftIds[newLeftIds.length - 1] ?? null)
            : layout.groups.left.activeTabId,
      },
      right: {
        ...layout.groups.right,
        tabIds: newRightIds,
        activeTabId: tabId,
      },
    },
  };
}

export const createLayoutSlice: EditorSliceCreator<
  Pick<
    EditorStoreState,
    | 'restoreLayout'
    | 'splitRight'
    | 'moveToRight'
    | 'moveToLeft'
    | 'dockTab'
    | 'unsplit'
    | 'setActiveGroup'
    | 'setSplitRatio'
    | 'reorderTab'
  >
> = (set) => ({
  restoreLayout: (tabKey, persisted) =>
    set((state) => {
      const existing = state.tabs[tabKey];
      if (!existing || existing.tabs.length === 0) return state;

      const liveIds = existing.tabs.map((tab) => tab.id);
      const liveSet = new Set(liveIds);

      // 只保留仍存活的 id，且每个 id 至多归属一个 surface（G1 单值 surface）。
      const seen = new Set<string>();
      const leftIds = liveLayoutIds(persisted.groups.left.tabIds, liveSet, seen);
      const rightIds = liveLayoutIds(persisted.groups.right.tabIds, liveSet, seen);
      const pinnedIds = liveLayoutIds(persisted.pinnedTabIds, liveSet, seen);
      const dockLeftIds = liveLayoutIds(persisted.docked.left.tabIds, liveSet, seen);
      const dockRightIds = liveLayoutIds(persisted.docked.right.tabIds, liveSet, seen);

      // 未被快照覆盖的 tab（恢复过程中新建的）落左组，保证可达。
      for (const id of liveIds) {
        if (seen.has(id)) continue;
        seen.add(id);
        leftIds.push(id);
      }

      // 左组为空而右组有内容 ⇒ 并回左组（否则会渲染一片空 pane）。
      if (leftIds.length === 0 && rightIds.length > 0) {
        leftIds.push(...rightIds);
        rightIds.length = 0;
      }

      const leftActive = activeLayoutId(leftIds, persisted.groups.left.activeTabId);
      const rightActive = activeLayoutId(rightIds, persisted.groups.right.activeTabId);
      const pinnedActive = activeLayoutId(pinnedIds, persisted.pinnedActiveTabId);
      const dockLeftActive = activeLayoutId(dockLeftIds, persisted.docked.left.activeTabId);
      const dockRightActive = activeLayoutId(dockRightIds, persisted.docked.right.activeTabId);

      const isSplit = persisted.isSplit && leftIds.length > 0 && rightIds.length > 0;
      const activeGroupId: EditorGroupId =
        isSplit && persisted.activeGroupId === 'right' && rightActive ? 'right' : 'left';

      const next: EditorSplitLayout = {
        isSplit,
        ratio: clampRatio(persisted.ratio, 0.5),
        activeGroupId,
        groups: {
          left: { tabIds: leftIds, activeTabId: leftActive },
          right: { tabIds: rightIds, activeTabId: rightActive },
        },
        docked: {
          left: { tabIds: dockLeftIds, activeTabId: dockLeftActive },
          right: { tabIds: dockRightIds, activeTabId: dockRightActive },
        },
        pinnedTabIds: pinnedIds,
        pinnedActiveTabId: pinnedActive,
        pinnedPanelRatio: clampRatio(persisted.pinnedPanelRatio, 0.35),
      };

      const current = state.editorLayout[tabKey];
      const unchanged = current !== undefined && layoutsEqual(current, next);
      if (unchanged && state.lastTabActivation === null) return state;

      return {
        editorLayout: unchanged ? state.editorLayout : { ...state.editorLayout, [tabKey]: next },
        // 恢复后的前台唯一来源是布局（见接口注释）。
        lastTabActivation: null,
      };
    }),

  splitRight: (tabKey, tabId) =>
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
      const newLayout = rightSplitLayout(layout, tabId, true, false);
      if (!newLayout) return state;

      return {
        editorLayout: { ...state.editorLayout, [tabKey]: newLayout },
      };
    }),

  moveToRight: (tabKey, tabId) =>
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
      const newLayout = rightSplitLayout(layout, tabId, false, true);
      if (!newLayout) return state;

      return {
        editorLayout: { ...state.editorLayout, [tabKey]: newLayout },
      };
    }),

  moveToLeft: (tabKey, tabId) =>
    set((state) => {
      const layout = state.editorLayout[tabKey];
      if (!layout) return state;

      if (layout.groups.left.tabIds.includes(tabId)) return state;

      const newRightIds = layout.groups.right.tabIds.filter((id) => id !== tabId);
      const newLeftIds = [...layout.groups.left.tabIds, tabId];

      let newLayout: EditorSplitLayout = {
        ...layout,
        activeGroupId: 'left',
        groups: {
          left: {
            ...layout.groups.left,
            tabIds: newLeftIds,
            activeTabId: tabId,
          },
          right: {
            ...layout.groups.right,
            tabIds: newRightIds,
            activeTabId: newRightIds.length > 0 ? newRightIds[newRightIds.length - 1] : null,
          },
        },
      };

      if (newLayout.groups.right.tabIds.length === 0) {
        newLayout = { ...newLayout, isSplit: false };
      }

      return {
        editorLayout: { ...state.editorLayout, [tabKey]: newLayout },
      };
    }),

  dockTab: (tabKey, tabId, target) => {
    let changed = false;
    set((state) => {
      const existing = state.tabs[tabKey];
      if (!existing?.tabs.some((t) => t.id === tabId)) return state;
      const layout = state.editorLayout[tabKey];
      if (!layout) return state;
      // R9：pinned tab 拒绝停靠（不静默 unpin —— 调用方提示，不强行改变用户钉住意图）
      if (layout.pinnedTabIds.includes(tabId)) return state;

      const centerGroupId = layout.activeGroupId;
      const targetGroup =
        target === 'center' ? layout.groups[centerGroupId] : layout.docked[target];
      // 幂等：已在目标组且已是该组前台 ⇒ 无需移动，也不写 store（不触发订阅）
      if (targetGroup.tabIds.includes(tabId) && targetGroup.activeTabId === tabId) return state;

      // 先全域移除（四组都剔一遍），再插入目标组：单帧双挂载在构造上不可能（I3）
      const groups = {
        left: removeTabFromGroup(layout.groups.left, tabId),
        right: removeTabFromGroup(layout.groups.right, tabId),
      };
      const docked = {
        left: removeTabFromGroup(layout.docked.left, tabId),
        right: removeTabFromGroup(layout.docked.right, tabId),
      };

      let next: EditorSplitLayout;
      if (target === 'center') {
        groups[centerGroupId] = {
          tabIds: [...groups[centerGroupId].tabIds, tabId],
          // 从 dock 回中心：落到激活组并激活（用户意图 = 回到中间区看它）
          activeTabId: tabId,
        };
        next = { ...layout, activeGroupId: centerGroupId, groups, docked };
      } else {
        docked[target] = {
          tabIds: [...docked[target].tabIds, tabId],
          // 移进去就该看见它
          activeTabId: tabId,
        };
        next = { ...layout, groups, docked };
      }
      next = collapseEmptySplit(next);

      changed = true;
      return { editorLayout: { ...state.editorLayout, [tabKey]: next } };
    });
    return changed;
  },

  unsplit: (tabKey) =>
    set((state) => {
      const layout = state.editorLayout[tabKey];
      if (!layout || !layout.isSplit) return state;

      const allTabIds = [...layout.groups.left.tabIds, ...layout.groups.right.tabIds];
      const activeTabId =
        layout.activeGroupId === 'right'
          ? layout.groups.right.activeTabId
          : layout.groups.left.activeTabId;

      const newLayout: EditorSplitLayout = {
        ...layout,
        isSplit: false,
        activeGroupId: 'left',
        groups: {
          left: {
            tabIds: allTabIds,
            activeTabId: activeTabId ?? allTabIds[allTabIds.length - 1] ?? null,
          },
          right: { tabIds: [], activeTabId: null },
        },
      };

      return {
        editorLayout: { ...state.editorLayout, [tabKey]: newLayout },
      };
    }),

  setActiveGroup: (tabKey, groupId) =>
    set((state) => {
      const layout = state.editorLayout[tabKey];
      if (!layout || layout.activeGroupId === groupId) return state;

      const newLayout: EditorSplitLayout = {
        ...layout,
        activeGroupId: groupId,
      };

      const activatedTabId = newLayout.groups[groupId].activeTabId;
      return {
        // 换 pane 即改「前台」：投影必须跟上，否则仲裁/Cmd+W 仍指向上一个 pane 的 tab。
        editorLayout: { ...state.editorLayout, [tabKey]: newLayout },
        // 点了另一个 pane = 用户把「当前」转向它的前台 tab（侧栏高亮跟着换）。
        lastTabActivation: activatedTabId ? { tabKey, tabId: activatedTabId } : null,
      };
    }),

  setSplitRatio: (tabKey, ratio) =>
    set((state) => {
      const layout = state.editorLayout[tabKey];
      if (!layout) return state;

      const clamped = Math.max(0.3, Math.min(0.7, ratio));
      return {
        editorLayout: {
          ...state.editorLayout,
          [tabKey]: { ...layout, ratio: clamped },
        },
      };
    }),

  reorderTab: (tabKey, groupId, tabId, overId) =>
    set((state) => {
      const layout = state.editorLayout[tabKey];
      if (!layout) return state;
      const group = layout.groups[groupId];
      if (!group) return state;

      const oldIndex = group.tabIds.indexOf(tabId);
      const newIndex = group.tabIds.indexOf(overId);
      if (oldIndex === -1 || newIndex === -1 || oldIndex === newIndex) return state;

      const newTabIds = [...group.tabIds];
      newTabIds.splice(oldIndex, 1);
      newTabIds.splice(newIndex, 0, tabId);

      return {
        editorLayout: {
          ...state.editorLayout,
          [tabKey]: {
            ...layout,
            groups: {
              ...layout.groups,
              [groupId]: {
                ...group,
                tabIds: newTabIds,
              },
            },
          },
        },
      };
    }),
});
