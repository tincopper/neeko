/**
 * 统一 gutter 列合并器：单列，多贡献（registry 驱动）。
 *
 * 所有权：合并器只依赖 `gutter/contribution.ts` 的类型 + facet，不直读任何域的
 * StateField（各贡献经 `markers(state)` / `dependencies(state)` 自备快照）。新增能力
 * （coverage、AI、LSP Lens……）只需注册新 contribution，不改本文件（OCP）。
 *
 * ## 增量求值（T2，2026-12-16）
 *
 * CodeMirror 的 `Gutter.update` 对**每一个事务**都无条件调用 `markers(view)`
 * （含 effect-only 事务：指针 hover 收尾、派生数据到达、选区变化……）。因此合并器
 * **不能**在 `markers(view)` 里重建结果：它只读一个 StateField 快照（O(1)）。
 * 快照的 `update` 逐项比较各贡献 `dependencies(state)` 的引用（`Object.is`）：
 * 全部相同 ⇒ 返回上一轮快照（同一对象 ⇒ `Gutter.update` 的 `RangeSet.eq` 走同一
 * RangeSet 快路径，DOM 零工作）；有变化 ⇒ 调 `markers(state)` 重建一次（O(k) 归并，
 * 不再有旧实现 `linesOf` + 逐行 `markersOf` 的 O(M²) 扫描）。
 *
 * 行为契约：
 * - 单列（`cm-annotations-gutter`，承载 run / 状态等标注）；无图标行不产生 marker
 *   （零开销），无第二列。断点不在此列 —— 它画在行号槽内（`lineNumbers` 的
 *   `lineNumberMarkers`），见 `gutter/breakpointLineNumberMarkers.ts`。
 * - 同行多贡献按 `priority` 排序渲染（小在先/左），同 priority 按注册序（稳定）。
 * - 事件路由：`[data-gutter-contribution]` 显式命中 → 对应 `onClick`（返回 true
 *   吞掉）；未命中（空白区）/ 无 onClick / onClick 返回 false → 冒泡给列级
 *   toggle（旧"冒泡即断点"语义的显式化）。payload 取自快照（不再逐次扫 field）。
 * - eq = 行号 + parts（id 相同且 payload **引用**相同，`Object.is`）：payload 由
 *   贡献在重建时产出，重建之外引用稳定 ⇒ 未变行不重建 DOM；不做 `JSON.stringify`。
 * - 不设 `initialSpacer`：列宽已由主题 `width:auto + minWidth:16px` 稳定；
 *   spacer 会以隐藏 GutterElement 常驻列内，改变 `.cm-gutterElement` 计数语义。
 */
import { RangeSet, RangeSetBuilder, StateField, type Extension } from '@codemirror/state';
import { EditorView, gutter, GutterMarker } from '@codemirror/view';

import {
  gutterContributions,
  type GutterContribution,
  type GutterHit,
  type GutterLineContext,
} from './contribution';

/** 列装配：行上下文 + 贡献表 + 列级回调（toggle/hover 语义由装配点注入）。 */
export interface UnifiedGutterOptions {
  fileName: string;
  editable: boolean;
  contributions: Array<GutterContribution<unknown>>;
  /** 空白区 / 非吞没点击 → 列级断点 toggle（debug 语义，装配点绑定）。 */
  onColumnClick: (view: EditorView, lineFrom: number) => boolean;
  onColumnHover: (view: EditorView, lineFrom: number) => boolean;
  onColumnLeave: (view: EditorView) => boolean;
}

/** 同行冲突规则（最小实现：run 优先硬规则）。
 *
 * 用例属性行（Rust `#[test]`/`#[tokio::test]` 行）只显示 play 图标，不提供断点：
 * 同行同时有 run 与 breakpoint 片段时丢弃断点片段（active 红点与 hover
 * ghost 同理丢弃——ghost 只是 breakpoint 贡献的另一种 payload）。
 * 扩展点：后续贡献（coverage 等）若需与断点互斥，把互斥声明收敛到此一处
 * （如 `excludes: ['breakpoint']` 注册表），合并器按声明过滤，不碰各贡献。
 */
const CONFLICT_WINNER = 'run';
const CONFLICT_LOSER = 'breakpoint';

interface ComposedPart {
  id: string;
  payload: unknown;
}

/**
 * payload 值相等（纯数据契约，T2）：结构化比较，**不用 `JSON.stringify`**。
 *
 * 旧实现 `JSON.stringify(a) === JSON.stringify(b)` 每次 eq 都做两次序列化（每个 marker、
 * 每次重建）；含循环引用的 payload 还会抛错被吞成「不等」→ 触发无谓 DOM 重建。
 * 这里按值比较：`Object.is` 短路 → 数组逐项 → Date/Map/Set 按内容 → 普通对象逐键
 * （键序无关，`seen` 对环引用短路）。
 */
function payloadValueEqual(a: unknown, b: unknown, seen: Map<object, object> = new Map()): boolean {
  if (Object.is(a, b)) return true;
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return false;
  const aObj = a as object;
  const bObj = b as object;
  if (seen.get(aObj) === bObj) return true;
  seen.set(aObj, bObj);
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    return a.every((item, i) => payloadValueEqual(item, b[i], seen));
  }
  if (a instanceof Date || b instanceof Date) {
    return a instanceof Date && b instanceof Date && a.getTime() === b.getTime();
  }
  if (a instanceof Map || b instanceof Map) {
    if (!(a instanceof Map) || !(b instanceof Map) || a.size !== b.size) return false;
    for (const [k, v] of a) {
      if (!b.has(k) || !payloadValueEqual(v, b.get(k), seen)) return false;
    }
    return true;
  }
  if (a instanceof Set || b instanceof Set) {
    if (!(a instanceof Set) || !(b instanceof Set) || a.size !== b.size) return false;
    for (const v of a) if (!b.has(v)) return false;
    return true;
  }
  const aKeys = Object.keys(a);
  const bKeys = Object.keys(b);
  if (aKeys.length !== bKeys.length) return false;
  for (const k of aKeys) {
    if (!Object.prototype.hasOwnProperty.call(b, k)) return false;
    if (
      !payloadValueEqual((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k], seen)
    ) {
      return false;
    }
  }
  return true;
}

/**
 * 单行组合 marker：同行各贡献按 priority 顺序共存（两者皆无的行不建 marker）。
 * 渲染分发经构造期捕获的贡献表；eq 只看行号 + parts（id 与 payload 引用）。
 */
export class ComposedMarker extends GutterMarker {
  constructor(
    readonly line: number,
    readonly parts: ComposedPart[],
    private readonly contribs: ReadonlyMap<string, GutterContribution<unknown>>,
  ) {
    super();
  }

  eq(other: ComposedMarker): boolean {
    return (
      other.line === this.line &&
      other.parts.length === this.parts.length &&
      this.parts.every(
        (part, i) =>
          other.parts[i].id === part.id && payloadValueEqual(other.parts[i].payload, part.payload),
      )
    );
  }

  toDOM(): HTMLElement {
    const cell = document.createElement('div');
    cell.className = 'cm-unified-gutter-cell';
    for (const part of this.parts) {
      const contrib = this.contribs.get(part.id);
      if (!contrib) continue;
      const hit: GutterHit<unknown> = {
        contributionId: part.id,
        line: this.line,
        payload: part.payload,
        // 渲染期占位：真值只在 onClick 事件期由命中片段 rect 推导。
        anchorRect: new DOMRect(),
      };
      let el: HTMLElement | null = null;
      try {
        el = contrib.render(hit);
      } catch {
        el = null;
      }
      if (el) cell.appendChild(el);
    }
    return cell;
  }
}

/** 统一 gutter 列 class（协议常量：测试与主题共用的唯一名字）。 */
export const ANNOTATIONS_GUTTER_CLASS = 'cm-annotations-gutter';

/** 列宽自适应覆盖（各贡献的图标样式复用各自模块主题，不在此重定义）。 */
const unifiedGutterTheme = EditorView.theme({
  [`.${ANNOTATIONS_GUTTER_CLASS}`]: {
    width: 'auto',
    minWidth: '16px',
  },
  [`.${ANNOTATIONS_GUTTER_CLASS} .cm-gutterElement`]: {
    display: 'flex',
    alignItems: 'center',
    padding: '0 2px',
  },
  '.cm-unified-gutter-cell': {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    gap: '3px',
  },
});

/** 合并器快照：依赖指纹 + 已归并的 RangeSet + 行索引（点击路由 O(1)）。 */
interface UnifiedGutterSnapshot {
  readonly deps: readonly unknown[];
  readonly markers: RangeSet<ComposedMarker>;
  readonly byLine: ReadonlyMap<number, ComposedMarker>;
}

function collectDeps(
  contributions: readonly GutterContribution<unknown>[],
  state: Parameters<GutterContribution['dependencies']>[0],
): readonly unknown[] {
  const deps: unknown[] = [];
  for (const contrib of contributions) {
    try {
      deps.push(...contrib.dependencies(state));
    } catch {
      // 依赖读失败（field 未装配 / 贡献异常）→ 记 undefined 占位，保持长度稳定。
      deps.push(undefined);
    }
  }
  return deps;
}

function sameDeps(a: readonly unknown[], b: readonly unknown[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (!Object.is(a[i], b[i])) return false;
  }
  return true;
}

/**
 * 归并所有贡献的行标记：先按行聚合 parts（同贡献同 id 去重），再应用同行冲突规则，
 * 最后按行号升序建 RangeSet（每行一个 ComposedMarker）。只在依赖变化时调用。
 */
function buildUnifiedSnapshot(
  state: Parameters<GutterContribution['markers']>[0],
  ordered: readonly GutterContribution<unknown>[],
  contribsById: ReadonlyMap<string, GutterContribution<unknown>>,
  fileName: string,
  editable: boolean,
): UnifiedGutterSnapshot {
  const deps = collectDeps(ordered, state);
  const docLines = state.doc.lines;
  const byLine = new Map<number, ComposedPart[]>();

  for (const contrib of ordered) {
    let items: ReturnType<GutterContribution['markers']> = [];
    try {
      items = contrib.markers(state);
    } catch {
      continue;
    }
    for (const item of items) {
      const lineNo = item.line;
      if (lineNo < 1 || lineNo > docLines) continue;
      const ctx: GutterLineContext = { line: lineNo, fileName, editable };
      let gate = false;
      try {
        gate = contrib.when(ctx);
      } catch {
        continue;
      }
      if (!gate) continue;
      const parts = byLine.get(lineNo);
      if (parts) {
        if (parts.some((p) => p.id === contrib.id)) continue;
        parts.push({ id: contrib.id, payload: item.payload });
      } else {
        byLine.set(lineNo, [{ id: contrib.id, payload: item.payload }]);
      }
    }
  }

  // 同行冲突（CONFLICT_WINNER 优先）：有用例片段的行丢弃断点片段。
  for (const [conflictLine, conflictParts] of byLine) {
    if (
      conflictParts.some((p) => p.id === CONFLICT_WINNER) &&
      conflictParts.some((p) => p.id === CONFLICT_LOSER)
    ) {
      byLine.set(
        conflictLine,
        conflictParts.filter((p) => p.id !== CONFLICT_LOSER),
      );
    }
  }

  const builder = new RangeSetBuilder<ComposedMarker>();
  const markerByLine = new Map<number, ComposedMarker>();
  for (const lineNo of [...byLine.keys()].sort((a, b) => a - b)) {
    const from = state.doc.line(lineNo).from;
    const marker = new ComposedMarker(lineNo, byLine.get(lineNo)!, contribsById);
    builder.add(from, from, marker);
    markerByLine.set(lineNo, marker);
  }
  return { deps, markers: builder.finish(), byLine: markerByLine };
}

/**
 * 统一 gutter 扩展：贡献表注册 + 单 gutter 列。
 *
 * 列里只剩「与行号无关的标注」（run / 状态）；断点与层级各有自己的落点
 * （行号槽内 / 行号右侧）。贡献缺席时退化为空列 —— 因此调用方应只在
 * **确有贡献**时装配（门控在 `useUnifiedGutter`）。
 */
export function createUnifiedGutterExtension(options: UnifiedGutterOptions): Extension {
  const { fileName, editable, contributions, onColumnClick, onColumnHover, onColumnLeave } =
    options;

  // Array.sort 稳定 → 同 priority 按注册序。贡献表 / 文件名 / editable 在扩展生命周期内
  // 不变（装配层变化会重建扩展 → 新 field → create 重新建快照）。
  const ordered = [...contributions].sort((a, b) => a.priority - b.priority);
  const contribsById = new Map(ordered.map((c) => [c.id, c]));

  const snapshotField = StateField.define<UnifiedGutterSnapshot>({
    create: (state) => buildUnifiedSnapshot(state, ordered, contribsById, fileName, editable),
    update(prev, tr) {
      const deps = collectDeps(ordered, tr.state);
      if (sameDeps(prev.deps, deps)) return prev;
      return buildUnifiedSnapshot(tr.state, ordered, contribsById, fileName, editable);
    },
  });

  /** 快照的 byLine 行索引（点击路由 / 空白区判定用）；字段缺席 → undefined。 */
  const snapshotOf = (state: Parameters<GutterContribution['markers']>[0]) => {
    try {
      return state.field(snapshotField, false);
    } catch {
      return undefined;
    }
  };

  return [
    // 每个贡献独立 provider（Facet.of 只收单值，多参静默丢弃）；
    // combine=flat 按扩展顺序拼接 → 注册序稳定。
    contributions.map((c) => gutterContributions.of(c)),
    snapshotField,
    gutter({
      class: ANNOTATIONS_GUTTER_CLASS,
      // O(1)：快照在依赖未变时是同一对象（RangeSet 同一引用 → Gutter.update 的
      // RangeSet.eq 走同一对象快路径）。
      markers(view) {
        return snapshotOf(view.state)?.markers ?? RangeSet.empty;
      },
      domEventHandlers: {
        mousedown(view, line, event) {
          let lineNo: number | null = null;
          try {
            lineNo = view.state.doc.lineAt(line.from).number;
          } catch {
            lineNo = null;
          }
          const marker = lineNo == null ? undefined : snapshotOf(view.state)?.byLine.get(lineNo);
          if (lineNo != null && marker) {
            const target = event.target;
            const fragment =
              target instanceof Element ? target.closest('[data-gutter-contribution]') : null;
            const contributionId = fragment?.getAttribute('data-gutter-contribution');
            if (contributionId && fragment instanceof Element) {
              const contrib = view.state
                .facet(gutterContributions)
                .find((c) => c.id === contributionId);
              const part = marker.parts.find((p) => p.id === contributionId);
              if (contrib?.onClick && part) {
                let handled = false;
                try {
                  handled = contrib.onClick(
                    {
                      contributionId,
                      line: lineNo,
                      payload: part.payload,
                      anchorRect: fragment.getBoundingClientRect(),
                    },
                    event as MouseEvent,
                  );
                } catch {
                  handled = false;
                }
                if (handled) {
                  // 开启浮层的这次 mousedown 不得继续冒泡到 document：上一份
                  // 浮层的 outside-click 监听（document 级）会把这次点击判为
                  // "外部点击"而立即 closeMenu，新菜单秒关（开↔关竞态）。
                  (event as MouseEvent).stopPropagation();
                  return true;
                }
              }
            }
          }
          // 用例行空白区吞掉：点 play 附近误触不再设断点（返回 true，不冒泡 toggle）。
          if (lineNo != null && marker?.parts.some((p) => p.id === CONFLICT_WINNER)) return true;
          return onColumnClick(view, line.from);
        },
        mouseover(view, line) {
          return onColumnHover(view, line.from);
        },
        mouseout(view) {
          return onColumnLeave(view);
        },
      },
    }),
    unifiedGutterTheme,
  ];
}
