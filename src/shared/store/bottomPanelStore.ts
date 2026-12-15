import type { StoreApi, UseBoundStore } from 'zustand';

import type { BottomPanelSlice } from './ui-slices/types';
import { useUiStateStore } from './uiStateStore';

/**
 * **本文件不持有状态** —— 状态在 `uiStateStore.ts`（单容器），这里只是底部槽那一半的 facade。
 *
 * 类型收窄成「底部动作 + 投影所需的上下文两字段」，所以 `useBottomPanelStore((s) => s.placements)`
 * 编译不过 —— 13 个消费点只可能在语义范围内使用它（单一职责在 import 边界上仍然成立）。
 *
 * 读占用一律走 `selectBottomPanelOwner`（本文件 re-export，与 `shared/ui-scope` 同一实现）：
 * 它包含 `byProject[id] → initialContext` 的兜底链，消费侧**不得**自己写
 * `s.byProject[id] ?? …`（那是症状 1/2 的形态，红线 17）。
 */
export const useBottomPanelStore = useUiStateStore as unknown as UseBoundStore<
  StoreApi<BottomPanelSlice>
>;

/** 底部固定面板槽位 id（定义点已经移到领域层 `shared/ui-scope`，这里保留导出以免消费侧全改）。 */
export type { BottomPanelId } from '@/shared/ui-scope';

export { selectBottomPanelLocked, selectBottomPanelOwner } from '@/shared/ui-scope';
