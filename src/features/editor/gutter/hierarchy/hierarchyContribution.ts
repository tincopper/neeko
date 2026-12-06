/**
 * 层级 lens 的**贡献 + 装配**（2.1）。
 *
 * 与断点/运行图标的关系（design §6 的 G1–G5，硬约束）：
 * - 本文件**不碰** `gutter/registry.ts` 的合并器与 `contribution.ts` 的接口（OCP）；
 * - 图标在**独立列**（`hierarchyGutterColumn`，IDEA 的 Implementations 列），与断点 /
 *   运行图标物理分列 —— 两者不可能互相覆盖，点击也不可能串（2026-12-05 真机：
 *   同列时层级圆圈压住断点红点、命中区互相挤压）；
 * - 因此 G1–G4 由**物理分列**保证，不再依赖 priority 排序与事件冒泡顺序。
 *
 * 调度（debounce / 并发 / 丢弃）在 `hierarchyLoader.ts`；覆盖状态在 `hierarchyOverlay.ts`。
 */
import type { Extension } from '@codemirror/state';

import {
  hierarchyCursorProjection,
  type HierarchyCursorProjectionOptions,
} from './hierarchyCursorProjection';
import { hierarchyInlay, hierarchyInlayTheme } from './hierarchyInlay';
import { createHierarchyLensLoader, type HierarchyLensConfig } from './hierarchyLoader';

export type { HierarchyLensConfig } from './hierarchyLoader';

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
  return [
    // 列不在这里：它必须落在**行号右侧**（装配顺序由组合根决定，见
    // `useEditorExtensions.postLineNumberExt`）。本入口只负责与文档同生命周期的扩展。
    createHierarchyLensLoader(config),
    // 行内 inlay 与 gutter 图标同源（overlay），零额外请求。
    hierarchyInlay({ onActivate: config.onActivate }),
    hierarchyInlayTheme,
    hierarchyCursorProjection(cursor),
  ];
}
