/**
 * Gutter provider 注册表：类型 + facet（P1 外壳，无实现）。
 *
 * 目标（research/recommendation.md §2）：断点 / 单测 / 未来能力（coverage、AI、
 * LSP Lens 等）统一扩展——各域自备 contribution，合并器（gutter/registry.ts）
 * 只依赖本模块的接口，不直读任何域的 StateField。
 *
 * ## 推模型（T2，2026-12-16）
 *
 * 旧接口是「拉模型」：`linesOf(state)` + 逐行 `markersOf(state, line)`。而 CodeMirror 的
 * `Gutter.update` 对**每一个事务**都无条件调用 `markers(view)`（`@codemirror/view`
 * `Gutter.update`）⇒ 合并器每次都要对 M 个候选行各扫一次 field（O(M²)），再用
 * `JSON.stringify` 比 payload 值。指针移动/选区/编辑/派生数据到达都会付这笔钱。
 *
 * 新接口是「推模型」：
 * - `markers(state)` 一次调用产出该贡献的全部行标记（O(M)）；
 * - `dependencies(state)` 声明它读到的 state 片段（引用比较）。合并器把它和上一轮
 *   快照的依赖逐项比较，**全部相同就复用上一轮快照**（不调 `markers`、不重建
 *   RangeSet、`Gutter.update` 的 `RangeSet.eq` 走同一对象快路径）。
 *
 * 新增 state 读取时必须同步补进 `dependencies`（漏写 ⇒ gutter 不更新）。
 */
import { Facet } from '@codemirror/state';
import type { EditorState } from '@codemirror/state';

/** 合并器行上下文：只给可序列化/稳定引用。 */
export interface GutterLineContext {
  /** 1-based 行号。 */
  line: number;
  fileName: string;
  editable: boolean;
}

/** 单行标记（一行至多一条；越界行号由合并器丢弃）。 */
export interface GutterLineMarker<P = unknown> {
  /** 1-based 行号。 */
  line: number;
  /** 如 RunTarget / TestCaseStatusInfo；按引用比较（供 marker eq）。 */
  payload: P;
}

/** 命中：事件委托反查的结果（替代"冒泡即断点"的隐式约定）。 */
export interface GutterHit<P = unknown> {
  contributionId: string;
  /** 1-based 行号。 */
  line: number;
  /** 如 TestCaseInfo；与 markers() 产出的 payload 同一引用（供 eq）。 */
  payload: P;
  /** 菜单锚点（现行 rect 语义保留；render 期为占位空 rect，事件期为真值）。 */
  anchorRect: DOMRect;
}

export interface GutterContribution<P = unknown> {
  /** 唯一 id：'breakpoint' | 'run' | 'coverage' | ... */
  id: string;
  /** 同行排序（小在先/左）；同值按注册序（稳定，Array.prototype.sort 稳定性保证）。 */
  priority: number;
  /** 门控：替代散落的 includeTestMarkers/isTestFile 布尔。 */
  when(ctx: GutterLineContext): boolean;
  /**
   * 该贡献 `markers(state)` 读到的全部 state 片段（按 `===` 逐项比较）。
   * 全部相同 ⇒ 合并器复用上一轮结果（不调用 `markers`、不重建）。漏写 ⇒ gutter 不更新。
   */
  dependencies(state: EditorState): readonly unknown[];
  /** 当前 state 下的全部行标记（每行至多一条；任意顺序，越界行号会被丢弃）。 */
  markers(state: EditorState): readonly GutterLineMarker<P>[];
  /** 渲染 cell 内片段；根节点必须带 data-gutter-contribution="<id>"。 */
  render(hit: GutterHit<P>): HTMLElement | null;
  /** 返回 true=吞掉（不再冒泡给列级 toggle）；false/缺省=冒泡。 */
  onClick?(hit: GutterHit<P>, ev: MouseEvent): boolean;
}

/** 注册表：各域贡献，合并器唯一依赖。combine=恒等（每贡献独立 provider，扩展顺序即注册序）。 */
export const gutterContributions = Facet.define<
  GutterContribution<unknown>,
  readonly GutterContribution<unknown>[]
>({
  combine: (values) => values,
});
