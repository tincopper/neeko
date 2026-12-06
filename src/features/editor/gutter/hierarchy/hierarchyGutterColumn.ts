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
 */
import { type Extension, RangeSetBuilder } from '@codemirror/state';
import { EditorView, GutterMarker, gutter } from '@codemirror/view';

import {
  buildHierarchyElement,
  HIERARCHY_CONTRIBUTION_ID,
  hierarchyLensTheme,
} from './hierarchyMarkers';
import {
  hierarchyOverlayField,
  hierarchyOverlayOf,
  type HierarchyOverlayEntry,
} from './hierarchyOverlay';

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
  return [
    hierarchyOverlayField,
    hierarchyLensTheme,
    EditorView.theme({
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
        const builder = new RangeSetBuilder<HierarchyMarker>();
        // 只读 tab 不给跳转入口：列仍在（保持横向布局稳定），但零 marker。
        if (!options.editable) return builder.finish();
        const overlay = hierarchyOverlayOf(view.state);
        if (overlay.size === 0) return builder.finish();
        for (const line of [...overlay.keys()].sort((a, b) => a - b)) {
          const entry = overlay.get(line);
          if (!entry) continue;
          if (line < 1 || line > view.state.doc.lines) continue;
          const from = view.state.doc.line(line).from;
          builder.add(from, from, new HierarchyMarker(entry, options.onActivate));
        }
        return builder.finish();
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
