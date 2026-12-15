import type { StateCreator } from 'zustand';

import { DEFAULT_ZONE_SIZE_PERCENT, DOCK_VIEW_META, MIN_ZONE_SIZE_PERCENT } from '@/shared/dock';

import type { LayoutSlice, UiStateStore } from './types';

/**
 * 布局偏好 slice —— 跨项目共享的那一半（`placements` / `viewSizes` / `leftSlotSize`）。
 *
 * 单独成 slice 的理由：它们的变更理由与「某个项目现在在看什么」无关 —— 用户拖一次图标、
 * 拉一次宽度，对所有项目生效。与项目现场混在一处时，任何布局改动都会碰到项目级状态，
 * 而项目级状态的写入又要解析 `activeProjectId`（两个层次的知识被绑死）。
 */
export const createLayoutSlice: StateCreator<UiStateStore, [], [], LayoutSlice> = (set, get) => ({
  placements: {},
  viewSizes: {},
  leftSlotSize: DEFAULT_ZONE_SIZE_PERCENT,

  setViewOnBar: (view, onBar) => {
    // 容器不上工具栏（D10）：能力校验留在 action 层，reducer 保持纯数据
    if (DOCK_VIEW_META[view]?.host === 'tabHost') return;
    const placement = get().placements[view];
    if (!placement || placement.onBar === onBar) return;
    set({ placements: { ...get().placements, [view]: { ...placement, onBar } } });
  },

  setViewSize: (view, size) => {
    const clamped = Math.max(size, MIN_ZONE_SIZE_PERCENT);
    if (get().viewSizes[view] === clamped) return;
    set({ viewSizes: { ...get().viewSizes, [view]: clamped } });
  },

  setLeftSlotSize: (size) => set({ leftSlotSize: size }),
});
