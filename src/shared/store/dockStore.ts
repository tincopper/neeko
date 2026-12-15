import type { UseBoundStore, StoreApi } from 'zustand';

import type { DockSlice } from './ui-slices/types';
import { useUiStateStore } from './uiStateStore';

/**
 * **本文件不持有状态** —— 状态在 `uiStateStore.ts`（单容器：布局偏好 + 项目现场 + 底部占用）。
 *
 * 保留这个 facade 而不是改 43 个 import 点，有两个理由：
 *
 * 1. 它没有状态，因此不构成红线 17 的「影子副本」；它是「用明确接口 re-export」的形态
 *    （架构基本原则 ③）。
 * 2. 类型收窄成 `LayoutSlice & ZoneSlice`，所以 `useDockStore((s) => s.zones)` **编译不过**
 *    —— 合并容器不会让消费侧顺势读遍全局状态；读某项目的现场必须走
 *    `selectDockLayoutState(state, projectId)` 投影。
 *
 * 新增 dock 相关状态前先问：它是**跨项目偏好**（→ layoutSlice）还是**项目现场**
 * （→ zoneSlice / bottomSlice）？两者的作用域不同，混放就是症状 1（切项目串台）。
 */
export const useDockStore = useUiStateStore as unknown as UseBoundStore<StoreApi<DockSlice>>;
