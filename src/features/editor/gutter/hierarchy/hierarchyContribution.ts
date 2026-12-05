/**
 * 层级 lens 的**贡献 + 装配**（2.1）。
 *
 * 与断点/运行图标的关系（design §6 的 G1–G5，硬约束）：
 * - 本文件**不碰** `gutter/registry.ts` 的合并器与 `contribution.ts` 的接口（OCP）；
 * - 图标是**独立片段**（`data-gutter-contribution="lsp-hierarchy"`），排在断点片段之后
 *   （priority 40），与断点/运行图标**同行并存**、不参与 `CONFLICT_WINNER/LOSER`；
 * - 点击只在自己的片段上被列级委托命中 → `onClick` 返回 `true` 吞掉事件，断点
 *   toggle 不会被触发；断点槽自己的点击走既有冒泡语义，与本贡献无关。
 *
 * 调度（debounce / 并发 / 丢弃）在 `hierarchyLoader.ts`；覆盖状态在 `hierarchyOverlay.ts`。
 */
import type { Extension } from '@codemirror/state';

import type { GutterContribution, GutterHit, GutterLineContext } from '../contribution';

import {
  hierarchyCursorProjection,
  type HierarchyCursorProjectionOptions,
} from './hierarchyCursorProjection';
import { createHierarchyLensLoader, type HierarchyLensConfig } from './hierarchyLoader';
import {
  HIERARCHY_CONTRIBUTION_ID,
  buildHierarchyElement,
  hierarchyLensTheme,
} from './hierarchyMarkers';
import { hierarchyOverlayOf, type HierarchyOverlayEntry } from './hierarchyOverlay';

export type { HierarchyLensConfig } from './hierarchyLoader';

/**
 * gutter 贡献：只读覆盖 field，**不做任何查询**。
 *
 * `linesOf` 只枚举有结果的行（不是全文档），合并器因此不会为无关系的行建 marker
 * （与断点列「无标记行零开销」同一不变量）。
 */
export function createHierarchyContribution(
  config: Pick<HierarchyLensConfig, 'onActivate'>,
): GutterContribution<HierarchyOverlayEntry> {
  return {
    id: HIERARCHY_CONTRIBUTION_ID,
    // 40 > test-status(30) > run(20) > breakpoint(10)：断点在最左、层级图标在最右，
    // 图标不覆盖断点命中矩形（G1）。不参与 CONFLICT_WINNER/LOSER（G4）。
    priority: 40,

    when(ctx: GutterLineContext): boolean {
      // 只读 tab 不提供跳转入口（点了也开不出目标），与 run 贡献同门控形态。
      return ctx.editable;
    },

    linesOf(state): readonly number[] {
      return [...hierarchyOverlayOf(state).keys()];
    },

    markersOf(state, line): { payload: HierarchyOverlayEntry } | null {
      const entry = hierarchyOverlayOf(state).get(line);
      return entry ? { payload: entry } : null;
    },

    render(hit: GutterHit<HierarchyOverlayEntry>): HTMLElement | null {
      const el = buildHierarchyElement(hit.payload);
      el.setAttribute('data-gutter-contribution', HIERARCHY_CONTRIBUTION_ID);
      return el;
    },

    onClick(hit: GutterHit<HierarchyOverlayEntry>): boolean {
      // 返回 true = 吞掉事件：列级 toggle（断点）不执行（G2）。
      config.onActivate(hit.payload);
      return true;
    },
  };
}

/**
 * 层级 lens 扩展（**唯一装配入口**）：覆盖 field + 主题 + 调度器 + 光标投影。
 *
 * 为什么把 field 与光标投影收在同一个入口：两者读同一份 overlay，分两处装配就会
 * 出现「field 重复声明」或「投影拿不到 field」。一个入口 = 一份状态，无隐式契约。
 *
 * `cursor` 是投影的**归属参数**：入口不自己猜投影键（`tab.id`），也不在渲染期读活动态 ——
 * 两者都由装配层注入（非活动 tab 不得发布提示，见 `hierarchyCursorProjection`）。
 *
 * 不注册 gutter 列（图标列由统一 gutter 提供），与 `createRunCodelensCore` 同构。
 */
export function createHierarchyLens(
  config: HierarchyLensConfig,
  cursor: HierarchyCursorProjectionOptions,
): Extension {
  return [hierarchyLensTheme, createHierarchyLensLoader(config), hierarchyCursorProjection(cursor)];
}
