/**
 * 层级 lens 的**覆盖状态**（叶子模块，被读方与写方共用 → 依赖无环）。
 *
 * 为什么是 StateField 而不是全局 store：lens 结果是**每个编辑器视图**的事实
 * （不同 tab 的文档/版本/视口都不同），且 gutter 的 `linesOf/markersOf` 必须在
 * **同步纯函数**里读到它。异步 loader（`hierarchyContribution.ts`）只能把结果经
 * effect 落进来 —— 与 `runLspOverlay.ts` 同构。
 *
 * 失效语义：
 * - **文档一变即整体清空**：行号是覆盖表的键，编辑后旧行号指向别的代码，
 *   保留它就是在错误的行上画图标（陈旧坐标比没有图标更糟）。
 * - 空图（`EMPTY`）是单例：无层级关系的文件不产生任何 marker，合并器不建行。
 */
import { StateEffect, StateField, type EditorState } from '@codemirror/state';

import type { HierarchyResult, HierarchyRole, HierarchyTarget } from '@/features/lsp';

/** 一行上的层级关系（语义层结果的行级投影）。 */
export interface HierarchyOverlayEntry {
  /** `interface` = 本行有 N 个实现；`implementation` = 本行有 N 个接口/trait 声明。 */
  role: HierarchyRole;
  /** 关系目标数（`⤓N` 的 N；反向通常为 1）。 */
  count: number;
  /** 语义层目标（已去重、已过滤自身）；点击图标时用于 0/1/N 分流。 */
  targets: HierarchyTarget[];
}

/** 行号（**1-based**，与 gutter 一致）→ 条目。 */
export type HierarchyOverlay = ReadonlyMap<number, HierarchyOverlayEntry>;

/** 空图单例：无关系 / 已失效共用，避免每次事务分配新 Map。 */
export const EMPTY_HIERARCHY_OVERLAY: HierarchyOverlay = new Map();

/** 异步 loader 写入覆盖结果（整批替换语义）。 */
export const setHierarchyOverlayEffect = StateEffect.define<HierarchyOverlay>();

/**
 * 唤醒信号：活动 tab 切回时补跑一轮（`useHierarchyActivation` 派发，调度器认它）。
 *
 * 为什么用 effect 而不是直接调调度器：调度器活在 ViewPlugin 实例里，装配层拿不到它；
 * 而「派发一次事务」是装配层唯一能对视图做的事（且在 effect 里，不在 CM 更新周期内）。
 * 与 overlay 同模块 —— 它是 lens 的状态定义叶子，读写两侧共用。
 */
export const wakeHierarchyLensEffect = StateEffect.define<null>();

/**
 * 一轮查询的产出：行（1-based）→ 条目；无关系的行不进表（纯函数，可单测）。
 *
 * 入参用结构化最小形状（只要 `line` / `role` / `targets`）而不是 `DeclarationLine`：
 * 本模块因此不依赖 `hierarchyPlan`，保持叶子地位。
 */
export function buildHierarchyOverlay(
  plan: ReadonlyArray<{ line: number }>,
  results: ReadonlyArray<Pick<HierarchyResult, 'role' | 'targets'> | null>,
): HierarchyOverlay {
  const overlay: Map<number, HierarchyOverlayEntry> = new Map();
  plan.forEach((decl, i) => {
    const r = results[i];
    if (r && r.targets.length > 0)
      overlay.set(decl.line + 1, { role: r.role, count: r.targets.length, targets: r.targets });
  });
  return overlay;
}

export const hierarchyOverlayField = StateField.define<HierarchyOverlay>({
  create: () => EMPTY_HIERARCHY_OVERLAY,
  update(value, tr) {
    // 编辑使行号键失效 → 先清空；同一次事务内的 effect 再覆盖（顺序有意：
    // 先失效后写入，避免一次「改了内容又带旧结果」的事务留下陈旧行）。
    let next: HierarchyOverlay = tr.docChanged ? EMPTY_HIERARCHY_OVERLAY : value;
    for (const effect of tr.effects) {
      if (effect.is(setHierarchyOverlayEffect)) next = effect.value;
    }
    return next;
  },
});

/**
 * 读覆盖结果（外域经此处取快照，不直接碰 field）。
 *
 * field 缺席（lens 未装配 / 只读 tab）→ 空图而不是抛错：贡献的 `linesOf`
 * 在合并器里被 try/catch 包裹，但显式返回空图能让「未装配」与「无关系」同义。
 */
export function hierarchyOverlayOf(state: EditorState): HierarchyOverlay {
  try {
    return state.field(hierarchyOverlayField);
  } catch {
    return EMPTY_HIERARCHY_OVERLAY;
  }
}
