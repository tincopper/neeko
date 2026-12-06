/**
 * 断点的**行号槽内**渲染（IDEA 的做法）。
 *
 * 为什么不再单独一列：IDEA 的断点点在行号数字的左侧，与行号共用一格；单独开一列会
 * 让「行号 | 断点 | 代码」变成三段，横向空间被挤掉 16px，而且鼠标要在两列之间移动
 * 才能「点行号 / 点断点」（2026-12-05 用户反馈）。
 *
 * 载体：CodeMirror 6 的 `lineNumberMarkers` facet —— 它把 marker 画进 `cm-lineNumbers`
 * 那一格，且 `lineMarker()` 会在**已有 marker** 时跳过数字渲染（`if (others.some(m => m.toDOM)) return null`），
 * 所以「有断点的行」显示红点、「无断点的行」照常显示数字，正是 IDEA 的形态。
 *
 * 分工不变：
 * - **视觉**在本文件（`BreakpointMarker.toDOM`，纯 DOM）；
 * - **状态**在 debug 域的 `breakpointField` / `hoverLineField`（本文件只读快照）；
 * - **事件**仍走 `lineNumbers` 的 `domEventHandlers`（`useEditorBreakpoints` 已接好
 *   `mousedown` → `toggleBreakpointAt`），本文件不注册任何监听 —— 点数字与点红点是同一个处理器。
 */
import {
  type EditorState,
  type Extension,
  RangeSet,
  RangeSetBuilder,
  StateField,
} from '@codemirror/state';
import { GutterMarker, lineNumberMarkers } from '@codemirror/view';

import type { BreakpointEntry } from '@/features/runner/types';

import {
  breakpointField,
  breakpointGutterTheme,
  currentLineDecoField,
  hoverLineField,
  setBreakpointsEffect,
  setHoverLineEffect,
} from '../hooks/useBreakpointGutter';

/** marker 的三种视觉态（与既有 CSS 类名逐字一致，主题无需改动）。 */
type MarkerState = 'active' | 'disabled' | 'ghost';

class BreakpointMarker extends GutterMarker {
  constructor(readonly state: MarkerState) {
    super();
  }

  eq(other: BreakpointMarker): boolean {
    return other.state === this.state;
  }

  toDOM(): HTMLElement {
    const el = document.createElement('div');
    if (this.state === 'ghost') {
      el.className = 'cm-breakpoint-marker cm-breakpoint-marker--hover';
      el.title = 'Add breakpoint';
    } else if (this.state === 'disabled') {
      el.className = 'cm-breakpoint-marker cm-breakpoint-marker--disabled';
      el.title = 'Disabled breakpoint';
    } else {
      el.className = 'cm-breakpoint-marker';
      el.title = 'Breakpoint';
    }
    el.setAttribute('data-gutter-contribution', 'breakpoint');
    return el;
  }
}

const ACTIVE = new BreakpointMarker('active');
const DISABLED = new BreakpointMarker('disabled');
const GHOST = new BreakpointMarker('ghost');

/** 状态快照（field 缺席 → 空，与贡献层的容错同语义）。 */
function snapshot(state: EditorState): {
  breakpoints: readonly BreakpointEntry[];
  hover: number | null;
} {
  let breakpoints: readonly BreakpointEntry[] = [];
  let hover: number | null = null;
  try {
    breakpoints = state.field(breakpointField);
  } catch {
    // 未装配（无 debug pack）→ 空快照。
  }
  try {
    hover = state.field(hoverLineField);
  } catch {
    // 同上。
  }
  return { breakpoints, hover };
}

/**
 * 行号槽的 marker 集合：每个断点行一个 marker；hover 行在**没有断点**时出 ghost。
 *
 * `RangeSetBuilder` 要求按位置升序插入 —— 断点集合本身无序（用户添加顺序），这里必须排序。
 */
function buildMarkers(state: EditorState): RangeSet<BreakpointMarker> {
  const builder = new RangeSetBuilder<BreakpointMarker>();
  const { breakpoints, hover } = snapshot(state);
  const byLine = new Map<number, MarkerState>();
  for (const bp of breakpoints) {
    if (bp.line < 1 || bp.line > state.doc.lines) continue;
    byLine.set(bp.line, bp.enabled ? 'active' : 'disabled');
  }
  if (hover != null && hover >= 1 && hover <= state.doc.lines && !byLine.has(hover)) {
    byLine.set(hover, 'ghost');
  }
  for (const line of [...byLine.keys()].sort((a, b) => a - b)) {
    const from = state.doc.line(line).from;
    const kind = byLine.get(line)!;
    builder.add(from, from, kind === 'ghost' ? GHOST : kind === 'disabled' ? DISABLED : ACTIVE);
  }
  return builder.finish();
}

/**
 * 断点 → 行号槽的 StateField（`lineNumberMarkers` 是 facet，facet 只能由 state 派生）。
 *
 * 为什么用 StateField 而不是 ViewPlugin：`PluginSpec.provide` 拿到的是 **plugin 定义**
 * 而不是实例值，无法按 plugin value 提供 facet；而 marker 只需要 state（`doc.lines` 做
 * 越界过滤、两个 debug field 做快照），field 完全够。
 */
const breakpointLineNumberField = StateField.define<RangeSet<BreakpointMarker>>({
  create: (state) => buildMarkers(state),
  update(value, tr) {
    // 只有影响渲染的三种变化才重算：文档行数、断点集合、hover 行。
    // 它们都是 field 依赖，CodeMirror 自己就能判断是否变化 —— 但 `RangeSet` 的
    // 值比较成本与重建相同（≤ 断点数），直接重算更简单且不会漏。
    if (
      !tr.docChanged &&
      !tr.effects.some((e) => e.is(setBreakpointsEffect) || e.is(setHoverLineEffect))
    ) {
      return value;
    }
    return buildMarkers(tr.state);
  },
  provide: (field) => lineNumberMarkers.from(field),
});

/**
 * 断点画在**行号槽内**的完整扩展集（**唯一装配入口**）。
 *
 * 三个字段 + 主题必须同批挂载 —— 少任何一个都会静默退化：
 * - `breakpointField` / `hoverLineField`：marker 的数据源（缺了 → 恒空，红点不出现）；
 * - `currentLineDecoField`：调试停点行高亮（缺了 → 停点无黄线，与断点无关但同属 debug 视觉）；
 * - `breakpointGutterTheme`：`.cm-breakpoint-marker` 的红点尺寸/颜色（缺了 → **DOM 有但看不见**，
 *   2026-12-05 实测踩到：marker 元素存在，但没有样式，视觉上等于「断点没显示」）。
 *
 * 与统一 gutter 的关系：断点不再走 `gutter()` 列，因此统一列只剩「运行图标」一类
 * 与行号无关的片段（若将来没有，统一列可整体消失）。层级 lane 仍是行号右侧的独立列。
 */
export function breakpointLineNumberMarkers(): Extension {
  return [
    breakpointField,
    hoverLineField,
    currentLineDecoField,
    breakpointGutterTheme,
    breakpointLineNumberField,
  ];
}
