/**
 * 层级 lane 的**独立 gutter 列**（IDEA 的 `Implementations` 列）。
 *
 * 为什么独立成列而不是塞进统一列：断点 / 运行图标是**可点击切换的调试状态**，层级标记是
 * **只读的导航提示**。塞进同一列时两者在视觉上贴在一起（2026-12-05 真机：层级圆圈压住
 * 断点红点），且命中区互相挤压 —— IDEA 也是两列（断点列 + 实现标记列）。
 *
 * 与统一列的关系：**完全并列、互不参与**。本列不读统一列的贡献表，统一列也不知道本列
 * 存在；两者唯一的共同点是都由组合根按固定顺序装配（层级列在断点列**右侧**）。
 *
 * 点击路由：本列自己的 `domEventHandlers.mousedown` 显式命中
 * `[data-gutter-contribution]` → `onActivate`，返回 `true` 吞掉事件。列级没有 toggle
 * 语义（断点列才有），因此「点层级图标不断点」由**物理分列**保证，不依赖冒泡顺序。
 *
 * 显隐：**文件级粘性**（`hierarchySeenField`）。本文件从未查到 Implementation/Overriding
 * → 整列 `display:none`，正文贴住行号；一旦查到过就保留（滚出视口 / 编辑清空 overlay 都
 * 不收回），直到换 tab 重建视图。为什么不是「当前视口有没有就算」：overlay 是视口级的，
 * 那样滚动时正文会左右跳 20px。
 */
import {
  type EditorState,
  type Extension,
  RangeSet,
  RangeSetBuilder,
  StateField,
} from '@codemirror/state';
import { EditorView, GutterMarker, gutter } from '@codemirror/view';

import {
  buildHierarchyElement,
  HIERARCHY_CONTRIBUTION_ID,
  hierarchyLensTheme,
} from './hierarchyMarkers';
import {
  hierarchyOverlayField,
  hierarchyOverlayOf,
  hierarchySeenField,
  hierarchySeenOf,
  type HierarchyOverlayEntry,
} from './hierarchyOverlay';

/**
 * 无层级条目时的根节点类名（`display:none` 收起整列）。
 *
 * 为什么落在**编辑器根节点**而不是 gutter 元素上：隐不隐是一个 `StateField` 事实，
 * `EditorView.editorAttributes.compute([field])` 能**声明式**挂上去 —— 不需要
 * ViewPlugin 去 `querySelector` 抢 gutter DOM（那要赌「我的插件比 gutter 插件后跑」
 * 且 gutter 元素可能还没渲染）。
 */
export const HIERARCHY_COLUMN_HIDDEN_CLASS = 'cm-hierarchy-column-hidden';

/** 单行 marker：只承载一个条目（本列只有一个贡献者，不需要合并器）。 */
class HierarchyMarker extends GutterMarker {
  constructor(
    readonly entry: HierarchyOverlayEntry,
    readonly onActivate: (entry: HierarchyOverlayEntry) => void,
  ) {
    super();
  }

  /** 值比较：条目 + 回调都相同就不重建 DOM（回调由装配层 memo 稳定）。 */
  eq(other: HierarchyMarker): boolean {
    return (
      other.onActivate === this.onActivate &&
      other.entry.role === this.entry.role &&
      other.entry.count === this.entry.count
    );
  }

  toDOM(): HTMLElement {
    const el = buildHierarchyElement(this.entry);
    el.setAttribute('data-gutter-contribution', HIERARCHY_CONTRIBUTION_ID);
    return el;
  }
}

interface HierarchyGutterSnapshot {
  readonly overlay: ReturnType<typeof hierarchyOverlayOf>;
  readonly doc: EditorState['doc'];
  readonly markers: RangeSet<HierarchyMarker>;
}

/** 层级列 markers 构建：只在 overlay 引用或 doc 变化时重算（T2）。 */
function buildHierarchyGutterMarkers(
  state: EditorState,
  overlay: ReturnType<typeof hierarchyOverlayOf>,
  onActivate: (entry: HierarchyOverlayEntry) => void,
  editable: boolean,
): RangeSet<HierarchyMarker> {
  const builder = new RangeSetBuilder<HierarchyMarker>();
  // 只读 tab 不给跳转入口：零 marker（列也随之不占位，见 `hierarchySeenField`）。
  if (!editable || overlay.size === 0) return builder.finish();
  for (const line of [...overlay.keys()].sort((a, b) => a - b)) {
    const entry = overlay.get(line);
    if (!entry) continue;
    if (line < 1 || line > state.doc.lines) continue;
    const from = state.doc.line(line).from;
    builder.add(from, from, new HierarchyMarker(entry, onActivate));
  }
  return builder.finish();
}

/**
 * 层级列扩展：`overlay` 是唯一数据源（与行内 inlay、状态栏提示同源）。
 *
 * 空 overlay → 零 marker（无图标行不产生 DOM），列宽由 CSS `minWidth` 兜住，
 * 不会因为「本行没标记」而让整列跳动。
 */
export function hierarchyGutterColumn(options: {
  onActivate: (entry: HierarchyOverlayEntry) => void;
  /** 只读 tab 不提供跳转入口（与 run 贡献同门控形态）。 */
  editable: boolean;
}): Extension {
  // 快照字段（T2）：`Gutter.update` 每个事务都调 `markers(view)`，这里按
  // overlay 引用 / doc 引用缓存结果；未变时返回同一 RangeSet（DOM 零工作）。
  const snapshotField = StateField.define<HierarchyGutterSnapshot>({
    create: (state) => {
      const overlay = hierarchyOverlayOf(state);
      return {
        overlay,
        doc: state.doc,
        markers: buildHierarchyGutterMarkers(state, overlay, options.onActivate, options.editable),
      };
    },
    update(prev, tr) {
      const overlay = hierarchyOverlayOf(tr.state);
      if (prev.overlay === overlay && prev.doc === tr.state.doc) return prev;
      return {
        overlay,
        doc: tr.state.doc,
        markers: buildHierarchyGutterMarkers(
          tr.state,
          overlay,
          options.onActivate,
          options.editable,
        ),
      };
    },
  });

  return [
    hierarchyOverlayField,
    hierarchySeenField,
    snapshotField,
    hierarchyLensTheme,
    // 列显隐：本视图从未出现层级条目 → 整列不占位。
    // 只读 tab 永远不会画图标（`markers` 直接返回空）→ 恒隐：即使有人往 state 里塞了
    // overlay，也不该为它留一列空白。
    options.editable
      ? EditorView.editorAttributes.compute(
          [hierarchySeenField],
          (state): Record<string, string> =>
            hierarchySeenOf(state) ? {} : { class: HIERARCHY_COLUMN_HIDDEN_CLASS },
        )
      : EditorView.editorAttributes.of({ class: HIERARCHY_COLUMN_HIDDEN_CLASS }),
    EditorView.theme({
      // 隐藏态整列不占位：gutter 是 scroller 的 flex 兄弟，纯 CSS 即可，不需重新 measure。
      [`&.${HIERARCHY_COLUMN_HIDDEN_CLASS} .cm-hierarchy-gutter`]: { display: 'none' },
      // 列宽固定 20px：图标 14px + 左右各 3px，与断点列（16px）分开后仍紧凑。
      // 固定宽度（不是 auto）是刻意的：`auto` 会随「本行有没有角标」伸缩，
      // 滚动时整列左右抖动一下。
      '.cm-hierarchy-gutter': { width: '20px', minWidth: '20px' },
      '.cm-hierarchy-gutter .cm-gutterElement': {
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '0',
      },
    }),
    gutter({
      class: 'cm-hierarchy-gutter',
      markers(view) {
        return view.state.field(snapshotField, false)?.markers ?? RangeSet.empty;
      },
      domEventHandlers: {
        mousedown(view, line, event) {
          const target = event.target;
          const fragment =
            target instanceof Element ? target.closest('[data-gutter-contribution]') : null;
          if (!(fragment instanceof Element)) return false;
          if (fragment.getAttribute('data-gutter-contribution') !== HIERARCHY_CONTRIBUTION_ID) {
            return false;
          }
          const entry = hierarchyOverlayOf(view.state).get(view.state.doc.lineAt(line.from).number);
          if (!entry) return false;
          options.onActivate(entry);
          return true;
        },
      },
    }),
  ];
}
