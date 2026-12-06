/**
 * 层级关系的**行内 inlay**（IDEA 的 `1 implementation` 形态）。
 *
 * 为什么要有：gutter 图标回答「这行有实现吗」，但用户得先知道去哪看；IDEA 的做法是把
 * 计数直接写在声明行尾 —— 扫一眼源码就知道「这个接口被谁实现了、有几个」。两者共用
 * 同一份 overlay（`hierarchyOverlayField`），因此**零额外请求**，且计数与图标不可能分叉。
 *
 * 只画**接口侧**（`role === 'interface'`）：实现侧的文案需要一个 trait/接口名，而
 * `HierarchyTarget` 里只有目标位置与行文本预览，没有可靠的名字字段 —— 宁可不画，
 * 也不要在行尾编一个可能错的名字。实现侧仍然由 gutter 的 `⤒` 承担。
 */
import type { Extension } from '@codemirror/state';
import { RangeSetBuilder } from '@codemirror/state';
import { Decoration, EditorView, ViewPlugin, WidgetType, type ViewUpdate } from '@codemirror/view';

import { hierarchyInlayText } from './hierarchyLabels';
import {
  hierarchyOverlayField,
  hierarchyOverlayOf,
  type HierarchyOverlayEntry,
} from './hierarchyOverlay';

/** 行尾 inlay 的 DOM 片段（纯视觉 + 点击分流，不含状态）。 */
class HierarchyInlayWidget extends WidgetType {
  constructor(
    readonly entry: HierarchyOverlayEntry,
    readonly onActivate: (entry: HierarchyOverlayEntry) => void,
  ) {
    super();
  }

  /** 值比较：同一条目 + 同一个回调 → 不重建 DOM（与 ComposedMarker 同款约定）。 */
  eq(other: HierarchyInlayWidget): boolean {
    return (
      other.onActivate === this.onActivate &&
      other.entry.role === this.entry.role &&
      other.entry.count === this.entry.count
    );
  }

  toDOM(): HTMLElement {
    const el = document.createElement('span');
    el.className = `cm-hierarchy-inlay cm-hierarchy-inlay--${this.entry.role}`;
    el.textContent = hierarchyInlayText(this.entry.role, this.entry.count) ?? '';
    el.title = `${hierarchyInlayText(this.entry.role, this.entry.count)} — click to open`;
    el.setAttribute('role', 'button');
    // mousedown 而不是 click：不让光标先跳到行尾（CM 的默认 mousedown 会移动选区）。
    el.addEventListener('mousedown', (event) => {
      event.preventDefault();
      event.stopPropagation();
      this.onActivate(this.entry);
    });
    return el;
  }

  /** 事件已由本 widget 处理，CM 不要再当编辑器手势解释。 */
  ignoreEvent(): boolean {
    return true;
  }
}

function buildInlayDecorations(
  view: EditorView,
  onActivate: (entry: HierarchyOverlayEntry) => void,
): ReturnType<RangeSetBuilder<Decoration>['finish']> {
  const overlay = hierarchyOverlayOf(view.state);
  const builder = new RangeSetBuilder<Decoration>();
  if (overlay.size === 0) return builder.finish();
  // overlay 的键是 1-based 行号；升序插入满足 RangeSetBuilder 的顺序要求。
  for (const line of [...overlay.keys()].sort((a, b) => a - b)) {
    const entry = overlay.get(line);
    if (!entry || entry.role !== 'interface' || entry.count < 1) continue;
    if (line < 1 || line > view.state.doc.lines) continue;
    builder.add(
      view.state.doc.line(line).to,
      view.state.doc.line(line).to,
      Decoration.widget({
        widget: new HierarchyInlayWidget(entry, onActivate),
        side: 1,
      }),
    );
  }
  return builder.finish();
}

/**
 * 行内 inlay 扩展：`overlay` 变（effect 派发）或文档变（行号/行尾偏移变）时重算。
 *
 * 重算成本 = 视口内条目数（≤ 单轮上限 40），与文档长度无关；`eq` 保证内容没变时
 * 不碰 DOM（滚动不闪烁）。
 */
export function hierarchyInlay(options: {
  onActivate: (entry: HierarchyOverlayEntry) => void;
}): Extension {
  return [
    hierarchyOverlayField,
    ViewPlugin.fromClass(
      class {
        decorations: ReturnType<typeof buildInlayDecorations>;

        constructor(view: EditorView) {
          this.decorations = buildInlayDecorations(view, options.onActivate);
        }

        update(update: ViewUpdate): void {
          // 只在**真正影响绘制**时重建：
          // - 文档变了 → 行尾偏移变；
          // - overlay 引用变了 → 计数/角色变（写入是 effect，docChanged=false）。
          // 光标移动 / 选择 / 滚动都会产生事务，但都不改变这两者 —— 用
          // `transactions.length > 0` 过滤等于每次点击都重建一遍 RangeSet。
          const overlayChanged =
            hierarchyOverlayOf(update.startState) !== hierarchyOverlayOf(update.state);
          if (update.docChanged || overlayChanged) {
            this.decorations = buildInlayDecorations(update.view, options.onActivate);
          }
        }
      },
      { decorations: (plugin) => plugin.decorations },
    ),
  ];
}

/**
 * 样式：**无底色、无边框**，只做「一行淡灰小字」。
 *
 * 为什么不加胶囊底：IDEA 的 inlay 就是裸文字；加底色会把每一行都变成一个按钮块，
 * 代码扫读时非常吵（2026-12-05 首版就是这样，用户反馈「丑」）。
 * 悬停只做颜色提升 + 下划线 —— 足够表达可点，又不改变行内节奏。
 */
export const hierarchyInlayTheme = EditorView.theme({
  '.cm-hierarchy-inlay': {
    marginLeft: '10px',
    fontFamily: 'var(--font-ui, system-ui, sans-serif)',
    fontSize: '0.82em',
    letterSpacing: '0.01em',
    color: 'var(--mono-fg-dim, #5c6370)',
    cursor: 'pointer',
    userSelect: 'none',
    whiteSpace: 'nowrap',
  },
  '.cm-hierarchy-inlay:hover': {
    color: 'var(--text-secondary, #c9d1d9)',
    textDecoration: 'underline',
    textUnderlineOffset: '2px',
  },
});
