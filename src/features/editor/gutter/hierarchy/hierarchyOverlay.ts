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

/**
 * 「本视图里是否出现过层级条目」——**文件级粘性**，纯显示用状态（不是事实层）。
 *
 * 为什么需要它：列恒在 20px 时，一份**根本没有** Implementation/Overriding 的文件
 * （md/json/无接口的类）白白占一列，正文被推开。而 overlay 是**视口级**的
 * （`linesInViewport`）—— 直接拿 `overlay.size > 0` 决定列宽，用户滚过无层级区域时
 * 正文就会左右跳 20px。
 *
 * 因此这里只记「曾经为真」：一旦某轮查到条目就永不回退，直到**视图重建**（宿主
 * `key={tab.id}`，换 tab / 换文件 = 新 `EditorState`）。编辑清空 overlay（行号键失效）
 * 不会让列消失，这正是不抖动的前提。
 *
 * 与 `hierarchyOverlayField` 一样是 `StateField`：读方是 gutter 列的主题 facet（同步纯函数）。
 */
export const hierarchySeenField = StateField.define<boolean>({
  create: () => false,
  update(seen, tr) {
    // 粘性：已为真不再回退（哪怕本轮 overlay 被清空 / 滚出视口）。
    if (seen) return true;
    for (const effect of tr.effects) {
      if (effect.is(setHierarchyOverlayEffect) && effect.value.size > 0) return true;
    }
    return false;
  },
});

/**
 * 读「本视图是否出现过层级条目」；field 缺席（未装配 / 只读 tab）→ `false`。
 *
 * 缺席即 `false` 而不是抛错：与 `hierarchyOverlayOf` 同惯例 —— 让「未装配」与
 * 「从未出现」同义，消费侧不需要两层判据。
 */
export function hierarchySeenOf(state: EditorState): boolean {
  try {
    return state.field(hierarchySeenField);
  } catch {
    return false;
  }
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
