import type { EditorGroupState, EditorSplitLayout, Tab } from '@/shared/types';
import { createDefaultEditorLayout, emptyEditorGroup } from '@/shared/types/editorGroup';

export function ensureLayout(
  layouts: Record<string, EditorSplitLayout>,
  tabKey: string,
  allTabIds: string[],
  activeTabId: string | null,
): EditorSplitLayout {
  if (layouts[tabKey]) return layouts[tabKey];
  const layout = createDefaultEditorLayout();
  layout.groups.left.tabIds = allTabIds;
  layout.groups.left.activeTabId = activeTabId;
  return layout;
}

/**
 * 把 tab 从 left/right 组移除并追加到 pinnedTabIds 末尾（多 pinned tabs 语义）。
 * 幂等：tab 已在 pinned 列表时直接返回原 layout。
 */
export function applyPin(layout: EditorSplitLayout, tabId: string): EditorSplitLayout {
  if (layout.pinnedTabIds.includes(tabId)) return layout;

  const newLeftIds = layout.groups.left.tabIds.filter((id) => id !== tabId);
  const newRightIds = layout.groups.right.tabIds.filter((id) => id !== tabId);
  const stillSplit = layout.isSplit && newRightIds.length > 0;

  return {
    ...layout,
    isSplit: stillSplit,
    activeGroupId: stillSplit ? layout.activeGroupId : 'left',
    pinnedTabIds: [...layout.pinnedTabIds, tabId],
    pinnedActiveTabId: tabId,
    groups: {
      left: {
        tabIds: newLeftIds,
        activeTabId:
          layout.groups.left.activeTabId === tabId
            ? newLeftIds.length > 0
              ? newLeftIds[newLeftIds.length - 1]
              : null
            : layout.groups.left.activeTabId,
      },
      right: {
        tabIds: newRightIds,
        activeTabId:
          layout.groups.right.activeTabId === tabId
            ? newRightIds.length > 0
              ? newRightIds[newRightIds.length - 1]
              : null
            : layout.groups.right.activeTabId,
      },
    },
    // 停靠在槽位宿主的 tab 被 pin 时必须先从 docked 组剔除 —— 否则同一 tab 同时在
    // pinned 与 docked 两组里（G1 单值 surface 破裂 = 双 PTY）。
    docked: {
      left: removeTabFromGroup(layout.docked.left, tabId),
      right: removeTabFromGroup(layout.docked.right, tabId),
    },
  };
}

/**
 * 从单个组移除 tab 并修复该组前台（与 closeTab 同向：优先左邻，其次右邻，再末项，空组 null）。
 *
 * **只修本组**：跨组的 `activeGroupId` / `isSplit` 收敛属于调用方的语义，不在此处猜。
 */
/** 从 tab 列表中移除后的邻居选择：优先左邻，其次右邻，无邻居返回 null。 */
export function adjacentTabId(tabIds: readonly string[], tabId: string): string | null {
  const idx = tabIds.indexOf(tabId);
  if (idx === -1) return null;
  return tabIds[idx - 1] ?? tabIds[idx + 1] ?? null;
}

export function removeTabFromGroup(group: EditorGroupState, tabId: string): EditorGroupState {
  const idx = group.tabIds.indexOf(tabId);
  if (idx === -1) return group;
  const tabIds = group.tabIds.filter((id) => id !== tabId);
  if (group.activeTabId !== tabId) return { tabIds, activeTabId: group.activeTabId };
  return { tabIds, activeTabId: adjacentTabId(group.tabIds, tabId) };
}

/** 源组被移空后收拢中心分屏（与 closeTab 的收拢语义一致：不留两片空 pane）。 */
export function collapseEmptySplit(layout: EditorSplitLayout): EditorSplitLayout {
  if (!layout.isSplit) return layout;
  if (layout.groups.right.tabIds.length === 0) {
    return { ...layout, isSplit: false, activeGroupId: 'left' };
  }
  if (layout.groups.left.tabIds.length === 0) {
    return {
      ...layout,
      isSplit: false,
      activeGroupId: 'left',
      groups: { left: layout.groups.right, right: emptyEditorGroup() },
    };
  }
  return layout;
}

/**
 * 从 pinned 列表移除 tab 并交接 pinnedActiveTabId（unpinTab / unpinTabTo 共用）。
 * 被移除的 tab 是当前 pinned 激活项时，激活权交给剩余第一个（无剩余则为 null）。
 */
export function releaseFromPinned(
  layout: EditorSplitLayout,
  tabId: string,
): { remainingPinned: string[]; pinnedActiveTabId: string | null } {
  const remainingPinned = layout.pinnedTabIds.filter((id) => id !== tabId);
  return {
    remainingPinned,
    pinnedActiveTabId:
      layout.pinnedActiveTabId === tabId ? (remainingPinned[0] ?? null) : layout.pinnedActiveTabId,
  };
}

/** 没有布局的 tab 空间（会话恢复出来的情况）：全部落左组，首条为前台。 */
export function defaultLayoutFor(tabs: readonly Tab[]): EditorSplitLayout {
  const layout = createDefaultEditorLayout();
  layout.groups.left.tabIds = tabs.map((tab) => tab.id);
  layout.groups.left.activeTabId = tabs[0]?.id ?? null;
  return layout;
}

/**
 * 布局里出现过的**全部** tab id（五个列表：pinned / 左 / 右 / 两个停靠槽）。
 *
 * 只给 `moveTabSpace` 的合并分支用：判断「这条 tab 是否已有归宿」不能只看 groups，
 * 否则 pinned / 停靠上的 tab 会被当成缺失而重复补进左组（同一 tab 双归属 ⇒ 双挂载）。
 */
export function layoutTabIds(layout: EditorSplitLayout): string[] {
  return [
    ...layout.pinnedTabIds,
    ...layout.groups.left.tabIds,
    ...layout.groups.right.tabIds,
    ...layout.docked.left.tabIds,
    ...layout.docked.right.tabIds,
  ];
}

/** 比例夹取：越界 / NaN 回落默认值（恢复快照里的数字来自磁盘，不可信）。 */
export function clampRatio(value: number, fallback: number): number {
  if (!Number.isFinite(value)) return fallback;
  if (value <= 0 || value >= 1) return fallback;
  return value;
}

export function groupsEqual(a: EditorGroupState, b: EditorGroupState): boolean {
  if (a.activeTabId !== b.activeTabId) return false;
  if (a.tabIds.length !== b.tabIds.length) return false;
  return a.tabIds.every((id, index) => id === b.tabIds[index]);
}

export function liveLayoutIds(
  ids: readonly string[],
  liveIds: ReadonlySet<string>,
  seen: Set<string>,
): string[] {
  const result: string[] = [];
  for (const id of ids) {
    if (!liveIds.has(id) || seen.has(id)) continue;
    seen.add(id);
    result.push(id);
  }
  return result;
}

export function activeLayoutId(ids: readonly string[], preferred: string | null): string | null {
  return preferred && ids.includes(preferred) ? preferred : (ids[ids.length - 1] ?? null);
}

/** 布局等价（避免恢复时写入结构相同的新对象、白白触发订阅）。 */
export function layoutsEqual(a: EditorSplitLayout, b: EditorSplitLayout): boolean {
  return (
    a.isSplit === b.isSplit &&
    a.ratio === b.ratio &&
    a.activeGroupId === b.activeGroupId &&
    a.pinnedActiveTabId === b.pinnedActiveTabId &&
    a.pinnedPanelRatio === b.pinnedPanelRatio &&
    a.pinnedTabIds.length === b.pinnedTabIds.length &&
    a.pinnedTabIds.every((id, index) => id === b.pinnedTabIds[index]) &&
    groupsEqual(a.groups.left, b.groups.left) &&
    groupsEqual(a.groups.right, b.groups.right) &&
    groupsEqual(a.docked.left, b.docked.left) &&
    groupsEqual(a.docked.right, b.docked.right)
  );
}
