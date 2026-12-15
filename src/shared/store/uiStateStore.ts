import { create } from 'zustand';
import { persist } from 'zustand/middleware';

import type { UiSnapshot } from '@/shared/ui-scope';

import { createBottomSlice } from './ui-slices/bottomSlice';
import { createLayoutSlice } from './ui-slices/layoutSlice';
import {
  createDefaultUiSnapshot,
  migrateFromV5,
  migrateFromV6,
  sanitizeUiSnapshot,
} from './ui-slices/sanitize';
import { createScopeSlice } from './ui-slices/scopeSlice';
import type { UiStateStore } from './ui-slices/types';
import { createZoneSlice } from './ui-slices/zoneSlice';

/**
 * 窗口视图状态的**唯一**容器：单 store 实例 + 单持久化快照 + 单 sanitize/migrate 入口。
 *
 * 三种语义（design §0）在同一份快照里各占一格，但不是 god 对象 —— 用 slice 拆分：
 * - `layoutSlice`  布局偏好（`placements` / `viewSizes` / `leftSlotSize`，跨项目共享）；
 * - `zoneSlice`    项目现场里的 zone 运行态（按 `activeProjectId` 写）；
 * - `bottomSlice`  项目现场里的底部单槽占用 + 用户否决位（显式 `projectId` 写）；
 * - `scopeSlice`   项目现场的生命周期（项目消失时删整行；唯一装配点是组合根的 prune）。
 *
 * 为什么不拆成三个 store：那会得到三个 prune 入口、三份 persist schema，以及「槽位归属改了、
 * 否决位没改」这类跨维度不变量只能靠「记得两边都调」来维持。此形态在项目内已有先例
 * （`features/runner/store/debug/`）。
 *
 * 两个 import 面，按「要做什么」选：
 *
 * - **动作**（切面板 / 开宿主 / 开关底部面板）走 `dockStore` / `bottomPanelStore` 两个 facade，
 *   它们各自把类型收窄成自己那一半（`s.zones` 越界编译不过）。
 * - **读单项目现场**（`zones` / `bottomPanel`）走本容器 + `shared/ui-scope` 的投影函数
 *   （`selectDockLayoutState` / `selectZoneRuntime` / `selectBottomPanelOwner`，红线 17）。
 *   投影需要容器字段（`byProject` / `initialContext`），facade 的收窄类型刻意不含它们，
 *   所以这类读点必须直接取容器快照 —— 且**禁止**自己写 `s.byProject[id] ?? …` 兜底。
 */

/**
 * 空输入即基线（默认布局只由 sanitize 一条实现给出）。
 *
 * 放在 slice 展开**之后**：slice 必须声明自己那一半字段的初值才能满足类型，而它们的初值是
 * 空壳；基线负责把「声明表 → 默认布局」灌进去（顺序若反过来，默认布局会被空壳覆盖）。
 */
const INITIAL = createDefaultUiSnapshot();

/** 持久化快照（不含 transient 记账，见 `partialize`）。 */
function persistable(state: UiStateStore): UiSnapshot {
  return {
    placements: state.placements,
    viewSizes: state.viewSizes,
    leftSlotSize: state.leftSlotSize,
    byProject: state.byProject,
    initialContext: state.initialContext,
  };
}

export const useUiStateStore = create<UiStateStore>()(
  persist(
    (...a) => ({
      ...createLayoutSlice(...a),
      ...createZoneSlice(...a),
      ...createBottomSlice(...a),
      ...createScopeSlice(...a),
      ...INITIAL,
    }),
    {
      // 键沿用 v6 的 `neeko-dock-layout`：原地升级，用户既有布局不丢（design §9）。
      name: 'neeko-dock-layout',
      version: 7,
      partialize: persistable,
      // 迁移只负责「旧形状 → 新形状」；合法性一律由 sanitize 收口（每次 merge 都跑）。
      // v5 的迁移链是 v5 → v6 → v7 两步：一步到位会逼 `migrateFromV5` 同时理解项目维度。
      migrate: (persisted, version) => {
        if (version < 6) return migrateFromV6(migrateFromV5(persisted));
        if (version < 7) return migrateFromV6(persisted);
        return persisted as UiSnapshot;
      },
      merge: (persisted, current) => ({ ...current, ...sanitizeUiSnapshot(persisted) }),
    },
  ),
);

export {
  createDefaultUiSnapshot,
  migrateFromV5,
  migrateFromV6,
  sanitizeUiSnapshot,
} from './ui-slices/sanitize';
