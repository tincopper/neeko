/**
 * 断点与「不可落断点」的行号槽渲染（IDEA 的形态）。
 *
 * ## 视觉契约
 *
 * | 行的状态 | 行号槽 | 载体 |
 * | --- | --- | --- |
 * | 有断点 | **红点顶替数字** | `toDOM`（CM 的 `lineMarker()` 在 marker 有 `toDOM` 时跳过数字） |
 * | 整行是注释 | 数字保留、光标非手型 | `elementClass`（只带 class，不夺走数字） |
 * | 其它 | 数字照常 | 无 marker |
 *
 * 「顶替」是刻意的：断点是这一行的**状态**，它与行号争同一个位置，不该各占一格。
 *
 * ## 为什么没有 hover ghost
 *
 * 曾经的第三态「hover 显示半透明圆点」是抖动之源：ghost 出现 ⇒ 数字节点被删 ⇒ 被删的
 * 节点触发 `mouseout` ⇒ 清 hover ⇒ 数字回来 ⇒ `mouseover` ⇒ 再出 ghost …（handler 返回
 * `false`，没人打断循环）。鼠标下方 DOM 反复重建，点击因此「有时不能一下子打上」
 * （2026-12-05 用户反馈）。
 *
 * 根因是**把提示当成了状态**。可点击性提示属于 CSS `:hover`（见 `breakpointGutterTheme`），
 * 不属于文档状态。现在 marker 集合只在断点集合 / 注释结构变化时才变，鼠标移动完全不碰它
 * —— 那个循环从结构上不可能发生。
 *
 * ## 两个字段，两种生命周期
 *
 * 断点是**用户状态**（点了就要立刻出现），注释行是**文档分析**（成本随规模增长）。
 * 把两者放进同一个字段会让「便宜且必须即时」的东西被「昂贵且可延迟」的东西拖累，
 * 所以拆成两个 StateField，各自决定重建时机：
 *
 * | 字段 | 触发 | 取树 |
 * | --- | --- | --- |
 * | {@link breakpointDotsField} | 文档变化 / 断点 effect | 不需要 |
 * | {@link blockedLinesField} | 防抖刷新 effect；文档变化时只 `map` 位置 | `syntaxTree`（不强制解析） |
 *
 * 两者互不知道对方（`lineNumberMarkers` 是 facet，值可以是多个 RangeSet 的数组）——
 * 「注释行上有断点仍可点掉」由 CSS 优先级表达（见主题里的 `cm-bp-line` 规则），
 * 不靠字段之间互相查询。
 *
 * ## 分工
 *
 * - **状态**：debug 域的 `breakpointField`（本文件只读快照）；
 * - **判据**：`language/runnableLine.ts`（注释行 → 不可落断点，语言差异在数据表里）；
 * - **视觉**：本文件决定 marker，样式在 `breakpointGutterTheme`；
 * - **事件**：`lineNumbers` 的 `domEventHandlers`（`useEditorExtensions` 装配），本文件不注册监听。
 */
import {
  type EditorState,
  type Extension,
  RangeSet,
  StateEffect,
  StateField,
} from '@codemirror/state';
import { GutterMarker, lineNumberMarkers } from '@codemirror/view';

import type { BreakpointEntry } from '@/features/runner/types';

import {
  breakpointField,
  breakpointGutterTheme,
  currentLineDecoField,
  setBreakpointsEffect,
} from '../hooks/useBreakpointGutter';
import { commentOnlyLines } from '../language/runnableLine';
import { debouncedRefresh, syntaxTreeGrew } from '../utils/debouncedRefresh';

/** 「注释行集合需要重算」—— 由防抖监听派发，字段消费。 */
export const refreshBlockedLinesEffect = StateEffect.define<null>();

/** 断点的两种视觉态（`enabled` 位；mute 已在 `useEditorBreakpoints` 折叠进来）。 */
type DotState = 'active' | 'disabled';

/**
 * 红点：**带 `toDOM`** —— 这是「顶替数字」的实现手段（CM 的 `lineMarker()` 见 `toDOM`
 * 就返回 null）。
 *
 * 同时带 `elementClass = 'cm-bp-line'`：让「这行有断点」在 CSS 里可判（用它压过注释行的
 * 非手型光标 —— 注释行上的历史断点必须仍可点掉），而不必让字段互相查询。
 */
class BreakpointDot extends GutterMarker {
  readonly elementClass = 'cm-bp-line';

  constructor(readonly state: DotState) {
    super();
  }

  eq(other: BreakpointDot): boolean {
    return other.state === this.state;
  }

  toDOM(): HTMLElement {
    const el = document.createElement('div');
    el.className =
      this.state === 'disabled'
        ? 'cm-breakpoint-marker cm-breakpoint-marker--disabled'
        : 'cm-breakpoint-marker';
    el.title = this.state === 'disabled' ? 'Disabled breakpoint' : 'Breakpoint';
    el.setAttribute('data-gutter-contribution', 'breakpoint');
    return el;
  }
}

const ACTIVE = new BreakpointDot('active');
const DISABLED = new BreakpointDot('disabled');

/**
 * 「整行是注释」的行：**只带 `elementClass`、不带 `toDOM`**。
 *
 * 两条契约都挂在这一个决定上：有 `toDOM` ⇒ 数字被顶掉；没有 ⇒ 只贡献 class，数字保留
 * （注释行仍需看清行号）。
 */
class BlockedLine extends GutterMarker {
  readonly elementClass = 'cm-bp-blocked';

  eq(other: BlockedLine): boolean {
    return other instanceof BlockedLine;
  }
}

const BLOCKED = new BlockedLine();

/** 断点行 → 红点（用户状态：即时、只依赖 `breakpointField`，不需要语法树）。 */
function buildDots(state: EditorState): RangeSet<GutterMarker> {
  let breakpoints: readonly BreakpointEntry[] = [];
  try {
    breakpoints = state.field(breakpointField);
  } catch {
    // 未装配（无 debug pack）→ 无红点。
  }
  const seen = new Set<number>();
  const ranges = [];
  for (const bp of breakpoints) {
    if (bp.line < 1 || bp.line > state.doc.lines || seen.has(bp.line)) continue;
    seen.add(bp.line);
    const from = state.doc.line(bp.line).from;
    ranges.push((bp.enabled ? ACTIVE : DISABLED).range(from));
  }
  return RangeSet.of(ranges, true);
}

/** 整行注释 → 不可落断点的提示（文档分析：延迟、按已解析的树）。 */
function buildBlocked(state: EditorState): RangeSet<GutterMarker> {
  const ranges = [];
  for (const line of commentOnlyLines(state)) {
    if (line < 1 || line > state.doc.lines) continue;
    ranges.push(BLOCKED.range(state.doc.line(line).from));
  }
  return RangeSet.of(ranges, true);
}

const breakpointDotsField = StateField.define<RangeSet<GutterMarker>>({
  create: (state) => buildDots(state),
  update(dots, tr) {
    if (!tr.docChanged && !tr.effects.some((e) => e.is(setBreakpointsEffect))) return dots;
    return buildDots(tr.state);
  },
});

const blockedLinesField = StateField.define<RangeSet<GutterMarker>>({
  create: (state) => buildBlocked(state),
  update(blocked, tr) {
    if (tr.effects.some((e) => e.is(refreshBlockedLinesEffect))) return buildBlocked(tr.state);
    // 编辑期间只跟随位置：内容是否仍是注释，等停顿后的刷新 effect 说了算。
    if (tr.docChanged) return blocked.map(tr.changes);
    return blocked;
  },
});

/** 两个字段各自投影进 `lineNumberMarkers`（facet 值是 RangeSet 数组，无需合并）。 */
const dotsForLineNumbers = lineNumberMarkers.compute([breakpointDotsField], (state) =>
  state.field(breakpointDotsField),
);
const blockedForLineNumbers = lineNumberMarkers.compute([blockedLinesField], (state) =>
  state.field(blockedLinesField),
);

/** 注释行集合的防抖刷新：输入停顿（或解析推进）后重算一次。 */
const blockedLinesRefresher = debouncedRefresh(
  (update) => update.docChanged || syntaxTreeGrew(update),
  (view) => {
    view.dispatch({ effects: refreshBlockedLinesEffect.of(null) });
  },
);

/**
 * 断点 + 注释行在**行号槽内**的完整扩展集（**唯一装配入口**）。
 *
 * 三个字段 + 主题 + 防抖监听必须同批挂载 —— 少任何一个都会静默退化：
 * - `breakpointField`：红点的数据源（缺了 → 恒空，红点不出现）；
 * - `currentLineDecoField`：调试停点行高亮（缺了 → 停点无黄线，与断点无关但同属 debug 视觉）；
 * - `breakpointGutterTheme`：红点尺寸/颜色 + 行号格布局 + 注释行光标（缺了 → **DOM 有但看不见**）；
 * - `blockedLinesRefresher`：注释行集合的防抖重算（缺了 → 只有打开时的快照，永不更新）。
 *
 * `documentFileName`（→ 注释语法家族）由**装配层**提供（`useEditorExtensions`）：
 * facet 缺省是空文件名 ⇒ 判据放行 ⇒ 注释行不标提示，点击仍会被拒。
 */
export function breakpointLineNumberMarkers(): Extension {
  return [
    breakpointField,
    currentLineDecoField,
    breakpointGutterTheme,
    breakpointDotsField,
    blockedLinesField,
    dotsForLineNumbers,
    blockedForLineNumbers,
    blockedLinesRefresher,
  ];
}
