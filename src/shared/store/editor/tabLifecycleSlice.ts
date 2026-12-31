import type { DockSlot } from '@/shared/dock/types';
import type { EditorGroupId, EditorSplitLayout, ProjectTabs, Tab } from '@/shared/types';
import { emitTabActivated } from '@/shared/utils/editorActivity';
import { tabSpaceKeyOf } from '@/shared/utils/tabIdentity';
import { MAX_TERMINAL_TABS } from '@/shared/utils/terminalTabTitle';
import { WorkspaceSession } from '@/shared/utils/workspaceRef';

import { selectActiveTabId } from '../editorTabSelectors';
import { resolveTabSurface } from '../tabSurfacePolicy';

import {
  adjacentTabId,
  collapseEmptySplit,
  defaultLayoutFor,
  ensureLayout,
  layoutTabIds,
  removeTabFromGroup,
} from './layout';
import { dropNavigateGoalFor } from './navigation';
import { cleanupSurfaceOf, runTabCleanup } from './tabCleanup';
import type { EditorSliceCreator, EditorStoreState } from './types';

function groupIdOfTab(layout: EditorSplitLayout, tabId: string): EditorGroupId {
  return layout.groups.right.tabIds.includes(tabId) ? 'right' : 'left';
}

function withDockedActive(
  layout: EditorSplitLayout,
  slot: 'left' | 'right',
  tabId: string,
): EditorSplitLayout {
  if (layout.docked[slot].activeTabId === tabId) return layout;
  return {
    ...layout,
    docked: { ...layout.docked, [slot]: { ...layout.docked[slot], activeTabId: tabId } },
  };
}

export const createTabLifecycleSlice: EditorSliceCreator<
  Pick<EditorStoreState, 'addTab' | 'closeTab' | 'activateTab' | 'moveTabSpace'>
> = (set, get) => ({
  addTab: (tab, targetGroup) =>
    set((state) => {
      const projectId = tabSpaceKeyOf(tab.scope);
      const existing = state.tabs[projectId];

      if (tab.data.kind === 'terminal') {
        const terminalCount = (existing?.tabs ?? []).filter(
          (t) => t.data.kind === 'terminal',
        ).length;
        // 配额门（唯一的硬门）：数字来自 `shared/utils/terminalTabTitle`，
        // 与 terminal 端口、侧栏入口同一来源。
        if (terminalCount >= MAX_TERMINAL_TABS) return state;
      }

      if (existing?.tabs.some((t) => t.id === tab.id)) return state;

      // Diff tabs: only allow one at a time, replace existing if opening a new one
      let filteredTabs = existing?.tabs ?? [];
      if (tab.data.kind === 'diff') {
        filteredTabs = filteredTabs.filter((t) => t.data.kind !== 'diff');
      }

      const projectTabs: ProjectTabs = existing
        ? { tabs: [...filteredTabs, tab] }
        : { tabs: [tab] };

      const newTabs = { ...state.tabs, [projectId]: projectTabs };

      const layout = ensureLayout(
        state.editorLayout,
        projectId,
        projectTabs.tabs.map((t) => t.id),
        tab.id,
      );
      // 落组：'pinned' 进 pinned 列表（末尾追加）并激活；其余落到指定组或
      // 缺省激活组。'pinned' 分支需把新 tab 从组里排除——ensureLayout 在
      // layout 缺失时会将 allTabIds 全塞进 left，避免 pinned/组双重归属。
      let newLayout: EditorSplitLayout;
      if (targetGroup === 'pinned') {
        newLayout = {
          ...layout,
          pinnedTabIds: [...layout.pinnedTabIds, tab.id],
          pinnedActiveTabId: tab.id,
          groups: {
            ...layout.groups,
            left: {
              ...layout.groups.left,
              tabIds: layout.groups.left.tabIds.filter((id) => id !== tab.id),
            },
            right: {
              ...layout.groups.right,
              tabIds: layout.groups.right.tabIds.filter((id) => id !== tab.id),
            },
          },
        };
      } else {
        // 新建 tab 的 surface 策略：调用方没指定落组时问一次（唯一策略点，见
        // `tabSurfacePolicy`；实现由 app 层注册）。显式 targetGroup 优先 —— 那是调用方
        // 的落组意图（`'pinned'` 更是用户的钉住意图），不该被种类策略覆盖。
        const surface = targetGroup ? null : resolveTabSurface(tab);
        // 双重守卫：策略是 app 层注册的，返回不存在的槽时不得把 tab 弄丢（静默丢 tab
        // 比落错区更难查），回落中心组。
        const dockedGroup = surface ? layout.docked[surface] : undefined;
        const activeGroupId = targetGroup ?? layout.activeGroupId;
        newLayout =
          surface && dockedGroup
            ? {
                ...layout,
                // `ensureLayout` 在 layout 缺失时会把新 tab 先塞进 left 组：必须剔除，
                // 否则一条 tab 同时属于中心与宿主（双挂载 = 双 PTY / 双 agent stream，I3）。
                groups: {
                  left: removeTabFromGroup(layout.groups.left, tab.id),
                  right: removeTabFromGroup(layout.groups.right, tab.id),
                },
                docked: {
                  ...layout.docked,
                  [surface]: {
                    tabIds: dockedGroup.tabIds.includes(tab.id)
                      ? dockedGroup.tabIds
                      : [...dockedGroup.tabIds, tab.id],
                    activeTabId: tab.id,
                  },
                },
              }
            : {
                ...layout,
                groups: {
                  ...layout.groups,
                  [activeGroupId]: {
                    ...layout.groups[activeGroupId],
                    tabIds: layout.groups[activeGroupId].tabIds.includes(tab.id)
                      ? layout.groups[activeGroupId].tabIds
                      : [...layout.groups[activeGroupId].tabIds, tab.id],
                    activeTabId: tab.id,
                  },
                },
              };
      }

      queueMicrotask(() => {
        emitTabActivated(projectId, tab.id, tab);
      });

      return {
        tabs: newTabs,
        editorLayout: { ...state.editorLayout, [projectId]: newLayout },
      };
    }),

  closeTab: (projectId, tabId) => {
    // 预取将被移除的 tab，用于按 kind 触发清理（browser 销毁 webview 等）。
    const current = get();
    const removed = current.tabs[projectId]?.tabs.find((t) => t.id === tabId);
    const pinned = current.editorLayout[projectId]?.pinnedTabIds.includes(tabId) ?? false;
    // surface 必须在移除前读：handler 拿到的 tab 对象已经不带布局归属。
    const surface = cleanupSurfaceOf(current.editorLayout[projectId], tabId);

    set((state) => {
      const existing = state.tabs[projectId];
      if (!existing) return state;

      const idx = existing.tabs.findIndex((t) => t.id === tabId);
      if (idx === -1) return state;

      if (state.editorLayout[projectId]?.pinnedTabIds.includes(tabId)) return state;

      const remaining = existing.tabs.filter((t) => t.id !== tabId);
      // 前台由布局派生（`selectActiveTabId`），不再读已删除的空间级投影。
      const foreground = selectActiveTabId(state, projectId);
      let newActiveId: string | null = foreground;

      if (foreground === tabId) {
        if (remaining.length === 0) {
          newActiveId = null;
        } else {
          const layout = state.editorLayout[projectId];
          const tabIds = layout
            ? layout.groups[groupIdOfTab(layout, tabId)].tabIds
            : existing.tabs.map((t) => t.id);
          newActiveId = adjacentTabId(tabIds, tabId) ?? remaining[remaining.length - 1].id;
        }
      }

      const newTabs = {
        ...state.tabs,
        [projectId]: { tabs: remaining },
      };

      let newEditorLayout = state.editorLayout;
      const layout = state.editorLayout[projectId];
      if (layout) {
        const groupId = groupIdOfTab(layout, tabId);
        let newLayout: EditorSplitLayout = {
          ...layout,
          groups: {
            ...layout.groups,
            [groupId]: removeTabFromGroup(layout.groups[groupId], tabId),
          },
        };
        newLayout = collapseEmptySplit(newLayout);

        // Ensure activeGroupId points to the group containing newActiveId.
        // Without this, closing the last tab in the active group while tabs
        // remain in the other group leaves a blank content area.
        if (newActiveId && newLayout.isSplit) {
          const leftHasTab = newLayout.groups.left.tabIds.includes(newActiveId);
          const rightHasTab = newLayout.groups.right.tabIds.includes(newActiveId);
          if (leftHasTab && !rightHasTab) {
            newLayout = { ...newLayout, activeGroupId: 'left' };
          } else if (rightHasTab && !leftHasTab) {
            newLayout = { ...newLayout, activeGroupId: 'right' };
          }
        }

        // 停靠在槽位宿主的 tab：同样从所在 docked 组剔除并修复该组前台（G1 单值 surface）
        const dockedSlot: DockSlot | null = layout.docked.left.tabIds.includes(tabId)
          ? 'left'
          : layout.docked.right.tabIds.includes(tabId)
            ? 'right'
            : null;
        if (dockedSlot) {
          newLayout = {
            ...newLayout,
            docked: {
              ...newLayout.docked,
              [dockedSlot]: removeTabFromGroup(newLayout.docked[dockedSlot], tabId),
            },
          };
        }

        newEditorLayout = { ...state.editorLayout, [projectId]: newLayout };
      } else if (remaining.length > 0) {
        // 不变量 I1（有 tab 的空间必有 layout）成立后本分支不可达，保留作防御：
        // 缺失 layout 时建一份与剩余 tab 同步的 layout，前台落到一个存活 tab（本节
        // 依赖的旧字段 `existing.activeTabId` 已删除，故用 remaining 推导）。
        const created = ensureLayout(
          state.editorLayout,
          projectId,
          remaining.map((t) => t.id),
          newActiveId ?? remaining[remaining.length - 1].id,
        );
        newEditorLayout = { ...state.editorLayout, [projectId]: created };
      }

      return {
        tabs: newTabs,
        editorLayout: newEditorLayout,
        // goal 指向的 tab 已随本次移除：同一 set 更新内清除，避免滞留目标日后「换弹」跳转。
        ...dropNavigateGoalFor(state, projectId, tabId),
      };
    });

    if (removed && !pinned) runTabCleanup(projectId, removed, { surface });
  },

  activateTab: (projectId, tabId) =>
    set((state) => {
      const existing = state.tabs[projectId];
      if (!existing) return state;

      if (!existing.tabs.some((t) => t.id === tabId)) return state;

      const activated = { tabKey: projectId, tabId };
      let newEditorLayout = state.editorLayout;
      const layout = state.editorLayout[projectId];
      if (layout) {
        // pinned tab 激活：只更新 pinned 面板激活状态，不把 tab 加入 left/right 组
        if (layout.pinnedTabIds.includes(tabId)) {
          newEditorLayout = {
            ...state.editorLayout,
            [projectId]: {
              ...layout,
              pinnedActiveTabId: tabId,
            },
          };
        } else if (layout.docked.left.tabIds.includes(tabId)) {
          // 停靠 tab：只改它所在宿主组的前台（不动中心 activeGroupId —— 两个 surface 正交）
          const next = withDockedActive(layout, 'left', tabId);
          newEditorLayout =
            next === layout ? state.editorLayout : { ...state.editorLayout, [projectId]: next };
        } else if (layout.docked.right.tabIds.includes(tabId)) {
          const next = withDockedActive(layout, 'right', tabId);
          newEditorLayout =
            next === layout ? state.editorLayout : { ...state.editorLayout, [projectId]: next };
        } else {
          let groupId: EditorGroupId = layout.activeGroupId;
          if (layout.groups.right.tabIds.includes(tabId)) groupId = 'right';
          else if (layout.groups.left.tabIds.includes(tabId)) groupId = 'left';
          newEditorLayout = {
            ...state.editorLayout,
            [projectId]: {
              ...layout,
              activeGroupId: groupId,
              groups: {
                ...layout.groups,
                [groupId]: {
                  ...layout.groups[groupId],
                  activeTabId: tabId,
                },
              },
            },
          };
        }
      } else {
        // 不变量 I1 成立后本分支不可达，保留作防御（缺失 layout 时建一份）。
        newEditorLayout = {
          ...state.editorLayout,
          [projectId]: ensureLayout(
            state.editorLayout,
            projectId,
            existing.tabs.map((t) => t.id),
            tabId,
          ),
        };
      }

      // Notify listeners after state is applied (MRU / recent files).
      queueMicrotask(() => {
        const tabs = get().tabs[projectId];
        const tab = tabs?.tabs.find((t) => t.id === tabId);
        emitTabActivated(projectId, tabId, tab);
      });

      // 激活 = 写布局（组激活 / pinned 两分支不变）；空间级与顶层投影字段已删除。
      // 同时记下「谁刚被点」—— 侧栏在中心与 dock 都有会话时据此决定高亮哪一行。
      return { editorLayout: newEditorLayout, lastTabActivation: activated };
    }),

  moveTabSpace: (fromKey, toKey) =>
    set((state) => {
      if (fromKey === toKey) return state;
      const fromTabs = state.tabs[fromKey];
      if (!fromTabs) return state;

      // tab 自身地址必须一起改：`tabSpaceKeyOf(scope)` 是 store 键的唯一推导源，
      // scope 留在旧地址就会让下一次 addTab / 清理落回一个已经空掉的空间。
      const targetSession = WorkspaceSession.fromKey(toKey);
      if (!targetSession) {
        console.warn('[editorStore] moveTabSpace: target key is not a workspace key', toKey);
      }
      const movedTabs: Tab[] = fromTabs.tabs.map((tab) =>
        tab.scope.kind === 'workspace' && targetSession
          ? { ...tab, scope: { kind: 'workspace', session: targetSession } }
          : tab,
      );

      const existing = state.tabs[toKey];
      const nextTabs: Record<string, ProjectTabs> = { ...state.tabs };
      delete nextTabs[fromKey];
      nextTabs[toKey] = existing ? { tabs: [...existing.tabs, ...movedTabs] } : { tabs: movedTabs };

      const movedLayout = state.editorLayout[fromKey] ?? defaultLayoutFor(movedTabs);
      const nextLayouts: Record<string, EditorSplitLayout> = { ...state.editorLayout };
      delete nextLayouts[fromKey];
      const targetLayout = state.editorLayout[toKey];
      if (!targetLayout) {
        // 主路径：整份布局换键（分屏 / 前端 / 比例 / pinned / 停靠全部保留）。
        nextLayouts[toKey] = movedLayout;
      } else {
        // 退化路径（目标键上已有残留空间）：只补可达性 —— 搬来的 id 若在目标布局里没有任何
        // 归宿，就追加进左组（**可达性优先于分屏细节**：那一份布局的左右分布不保证保留）。
        const present = new Set(layoutTabIds(targetLayout));
        const missing = layoutTabIds(movedLayout).filter((id) => !present.has(id));
        const leftIds = [...targetLayout.groups.left.tabIds, ...missing];
        const leftActive = targetLayout.groups.left.activeTabId;
        nextLayouts[toKey] = {
          ...targetLayout,
          groups: {
            ...targetLayout.groups,
            left: {
              tabIds: leftIds,
              activeTabId:
                leftActive && leftIds.includes(leftActive) ? leftActive : (leftIds[0] ?? null),
            },
          },
        };
      }

      return {
        tabs: nextTabs,
        editorLayout: nextLayouts,
        // 旧键上的意图导航已不可兑现（重开同文件时会被陈旧目标「换弹」跳转）。
        ...dropNavigateGoalFor(state, fromKey),
      };
    }),
});
