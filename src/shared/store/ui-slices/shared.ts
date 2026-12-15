import type { DockPlacement, DockLayoutState, DockSlot, DockZoneRuntime } from '@/shared/dock';
import { DOCK_SLOTS, placementsInSlot } from '@/shared/dock';
import {
  selectContext,
  selectDockLayoutState,
  type ProjectUiContext,
  type UiContextSource,
} from '@/shared/ui-scope';
import type { ProjectId } from '@/shared/utils/workspaceRef';

import type { UiStateStore } from './types';

/**
 * 容器内部的纯帮助函数（无 store 引用、无 React）。
 *
 * 与 `sanitize.ts` 分工：这里只做「比较 / 取键 / 造新状态片段」，那边的每个函数都把
 * **任意输入**折成合法值。混在一起会让「洗数据」和「拼状态」互相调用，测试也难分辨。
 */

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function finiteNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/** 快照里的 `onBar`：真值优先，缺省取声明表默认（`defaultOnBar` 缺省 true）。 */
export function onBarOf(raw: Record<string, unknown>, meta: { defaultOnBar?: boolean }): boolean {
  return typeof raw.onBar === 'boolean' ? raw.onBar : meta.defaultOnBar !== false;
}

/** order 是**槽内**相对序：每次改动后必须补齐 0..n-1（就地写，调用方持的是副本）。 */
export function normalizeOrders(placements: Record<string, DockPlacement>): void {
  for (const slot of DOCK_SLOTS) {
    placementsInSlot(placements, slot).forEach((placement, order) => {
      placements[placement.view] = { ...placement, order };
    });
  }
}

/**
 * 某个项目当前的视图现场（**唯一**兜底链实现点：`selectContext`）。
 *
 * slice 写状态前一律经它取现状：直接读 `state.byProject[id]` 会绕开 `initialContext`，
 * 于是「项目首次进入」的写入会从一个空对象起步（`zones` 缺失 ⇒ 运行期崩）。
 */
export function contextOf(state: UiContextSource, projectId: ProjectId | null): ProjectUiContext {
  return selectContext(state, projectId);
}

/**
 * 把「单项目布局状态」交给纯 reducer（`DockLayoutState` = 全局 placements + 该项目 zones）。
 *
 * 只是 `selectDockLayoutState` 的**转发**，不在容器里再写一遍 `{ placements, zones }` 的拼法：
 * 投影一旦有两处实现，就会出现「reducer 看到的 zones 与渲染看到的不一致」这种只在边缘态
 * 显形的分歧。`projectId === null` 时拿到的是 `initialContext` 的 zones，但所有无项目的
 * 调用点本来都会丢弃 zones 那一半，因此与「用 emptyContext」等价。
 */
export function layoutOf(
  state: UiContextSource & { placements: Readonly<Record<string, DockPlacement>> },
  projectId: ProjectId | null,
): DockLayoutState {
  return selectDockLayoutState(state, projectId);
}

/** 把一份新的项目现场写回 `byProject`（不可变更新，不与旧快照共享引用）。 */
export function withContext(
  state: UiContextSource,
  projectId: ProjectId,
  context: ProjectUiContext,
): Partial<UiStateStore> {
  return { byProject: { ...state.byProject, [projectId]: context } };
}

/** 只替换某项目的 zone 运行态（底部字段原样保留）。 */
export function withZones(
  state: UiContextSource,
  projectId: ProjectId,
  zones: Record<DockSlot, DockZoneRuntime>,
): Partial<UiStateStore> {
  return withContext(state, projectId, { ...contextOf(state, projectId), zones });
}
