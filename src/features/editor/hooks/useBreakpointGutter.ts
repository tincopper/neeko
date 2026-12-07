import { RangeSetBuilder, StateEffect, StateField } from '@codemirror/state';
import { Decoration, EditorView, type DecorationSet } from '@codemirror/view';
import { useCallback, useMemo } from 'react';

import { useDebugStore } from '@/features/runner/store/debugStore';
import type { BreakpointEntry } from '@/features/runner/types';
import type { ProjectId } from '@/shared/utils/workspaceRef';

import { isRunnableLine } from '../language/runnableLine';

// ── Effects / fields (exported so FileViewer lineNumbers can drive hover) ─

/** 断点条目（含 enabled 的视觉态：`useEditorBreakpoints` 已把 mute 折叠进来）。 */
export const setBreakpointsEffect = StateEffect.define<readonly BreakpointEntry[]>();
export const setHoverLineEffect = StateEffect.define<number | null>();
export const setCurrentLineEffect = StateEffect.define<number | null>();

/** 1-based lines with breakpoints（entry 形态，含视觉 enabled）。 */
export const breakpointField = StateField.define<readonly BreakpointEntry[]>({
  create: () => [],
  update(lines, tr) {
    for (const e of tr.effects) {
      if (e.is(setBreakpointsEffect)) return e.value;
    }
    return lines;
  },
});

/** 1-based line under mouse (hover ghost in BP gutter). */
export const hoverLineField = StateField.define<number | null>({
  create: () => null,
  update(line, tr) {
    for (const e of tr.effects) {
      if (e.is(setHoverLineEffect)) return e.value;
    }
    return line;
  },
});

/** Yellow current-statement line decoration. */
export const currentLineDecoField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(deco, tr) {
    for (const e of tr.effects) {
      if (e.is(setCurrentLineEffect)) {
        const line = e.value;
        if (line == null || line < 1 || line > tr.state.doc.lines) {
          return Decoration.none;
        }
        try {
          const lineObj = tr.state.doc.line(line);
          const builder = new RangeSetBuilder<Decoration>();
          builder.add(
            lineObj.from,
            lineObj.from,
            Decoration.line({ class: 'cm-debug-current-line' }),
          );
          return builder.finish();
        } catch {
          return Decoration.none;
        }
      }
    }
    return deco.map(tr.changes);
  },
  provide: (f) => EditorView.decorations.from(f),
});

// ── Helpers used by FileViewer lineNumbers handlers ───────────────────────

/**
 * Toggle breakpoint at a document position (line.from).
 *
 * **只拦「添加」**：注释行 / 空行没有可执行代码，打上断点也永远不会命中，所以在产生断点
 * 之前就拒掉（判据见 `language/runnableLine.ts`）。但**已有**的断点必须始终可以点掉 —— 那行
 * 后来被注释掉了也一样，否则用户无法删除它。
 */
export function toggleBreakpointAt(
  view: EditorView,
  lineFrom: number,
  onToggle: (line: number) => void,
): boolean {
  try {
    const lineNo = view.state.doc.lineAt(lineFrom).number;
    // Only if the field is installed (debug pack present)
    let current: readonly BreakpointEntry[] = [];
    try {
      current = view.state.field(breakpointField);
    } catch {
      return false;
    }
    const has = current.some((e) => e.line === lineNo);
    if (!has && !isRunnableLine(view.state, lineFrom)) return false;
    const next = has
      ? current.filter((e) => e.line !== lineNo)
      : [...current, { line: lineNo, enabled: true }].sort((a, b) => a.line - b.line);
    view.dispatch({ effects: setBreakpointsEffect.of(next) });
    onToggle(lineNo);
    return true;
  } catch {
    return false;
  }
}

export function setBreakpointHoverLine(view: EditorView, lineFrom: number | null): boolean {
  let next: number | null = null;
  if (lineFrom != null) {
    try {
      next = view.state.doc.lineAt(lineFrom).number;
    } catch {
      next = null;
    }
  }
  try {
    if (view.state.field(hoverLineField) === next) return false;
    view.dispatch({ effects: setHoverLineEffect.of(next) });
  } catch {
    return false;
  }
  return false;
}

export function clearBreakpointHoverLine(view: EditorView): boolean {
  try {
    if (view.state.field(hoverLineField) == null) return false;
    view.dispatch({ effects: setHoverLineEffect.of(null) });
  } catch {
    return false;
  }
  return false;
}

/** Apply yellow current-line highlight (1-based). */
export function applyDebugCurrentLine(view: EditorView, line: number | null): void {
  try {
    view.dispatch({ effects: setCurrentLineEffect.of(line) });
  } catch {
    // field not installed
  }
}

// ── Extension pack (NO lineNumbers — FileViewer always owns that) ─────────

/**
 * 断点 gutter 列样式（红点/ghost/行号 affordance/current-line 高亮）。
 * 统一 gutter 复用本主题（列宽由其覆盖为自适应），避免两处定义红点样式分叉。
 */
export const breakpointGutterTheme = EditorView.theme({
  // ── 行号槽（IDEA 形态：红点**顶替**数字）───────────────────────────────
  //
  // 顶替由 CodeMirror 完成：`lineNumberMarkers` 的 marker 若带 `toDOM`，
  // `lineMarker()` 就返回 null、不画数字（见 `gutter/breakpointLineNumberMarkers.ts`）。
  // 这里只负责让红点与数字走同一条中线。
  //
  // **没有 hover ghost**：可点击性提示走下面的 `:hover` 变亮，不进文档状态 ——
  // 靠增删节点实现的 ghost 会触发 `mouseout` → 清 hover → 数字回来 → `mouseover`
  // 的抖动循环（2026-12-05 用户反馈「有时不能一下子打上断点」）。
  '.cm-breakpoint-marker': {
    flex: '0 0 auto',
    width: '9px',
    height: '9px',
    borderRadius: '50%',
    backgroundColor: 'var(--accent-red, #e06c75)',
    boxShadow: '0 0 0 1px rgba(0, 0, 0, 0.25)',
  },
  // 参考实现（`gutter/breakpointContribution.ts`，生产不装配）的 hover 态：它仍产出
  // `cm-breakpoint-marker--hover`，样式留在这里以免「参考实现」指向不存在的规则。
  '.cm-breakpoint-marker--hover': {
    backgroundColor: 'color-mix(in srgb, var(--accent-red, #e06c75) 30%, transparent)',
    boxShadow: '0 0 0 1px color-mix(in srgb, var(--accent-red, #e06c75) 45%, transparent)',
  },
  // 禁用/静音断点：灰空心圆（对齐 lucide `Circle` 语义，CSS 画，不引入新图标组件）。
  '.cm-breakpoint-marker--disabled': {
    backgroundColor: 'transparent',
    boxShadow: 'inset 0 0 0 1.5px var(--text-muted, #7f848e)',
    opacity: '0.55',
  },
  // 整格可点 —— `lineNumbers` 的 `domEventHandlers.mousedown` 已接 toggle
  // （装配点：`useEditorExtensions`，本文件只负责样式与 fields）。
  '.cm-lineNumbers': {
    cursor: 'pointer',
    minWidth: '2.5em',
  },
  '.cm-lineNumbers .cm-gutterElement': {
    cursor: 'pointer',
    paddingRight: '8px',
    color: 'var(--text-muted, #7f848e)',
    // 红点是块级元素，默认会贴顶（数字靠 line-height 自然居中）—— flex 让两者同中线。
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'flex-end',
  },
  // 可点击性提示：数字变亮（纯 CSS，零状态）。
  '.cm-lineNumbers .cm-gutterElement:hover': {
    color: 'var(--text-primary, #abb2bf)',
  },
  // 整行是注释 ⇒ 不可落断点。**只用光标区分**（default vs pointer）：
  // 行号必须只有**一个颜色** —— 曾经用 `opacity: 0.55` 压暗，看起来像两种颜色的行号
  // （2026-12-05 用户反馈）。
  //
  // 这里显式重申 `color` 是为了压住上面的 `:hover` 变亮：注释行不该被点亮成
  // 「可以点」的样子（同等特异性下后写者胜）。
  '.cm-lineNumbers .cm-gutterElement.cm-bp-blocked': {
    color: 'var(--text-muted, #7f848e)',
    cursor: 'default',
  },
  // 注释行上的**历史断点**（先打在代码行、后来那行被注释掉）必须仍可点掉 ——
  // 所以「有断点」在光标上压过「不可落断点」。这是两个字段互不查询的代价与解法：
  // 优先级写在 CSS 里，不写在字段之间的依赖里。
  '.cm-lineNumbers .cm-gutterElement.cm-bp-line': {
    cursor: 'pointer',
  },
  '.cm-debug-current-line': {
    // 背景已迁往 editor.css（layered !important 胜 unlayered —— 见该文件「调试停点行」段）。
    // 此处只保留 decoration 专属的竖条；双写会被层叠反转意外盖住，反而不可预测。
  },
});

/** Store → CM breakpoint field 同步 effect 构造器（setBreakpointsEffect.of 的具名形态）。 */
export type BreakpointSyncEffect = (
  entries: readonly BreakpointEntry[],
) => StateEffect<readonly BreakpointEntry[]>;

const syncEffectOf: BreakpointSyncEffect = (entries) => setBreakpointsEffect.of(entries);

/**
 * 断点 gutter 的行号交互与同步。渲染在 `gutter/breakpointLineNumberMarkers.ts`，
 * 本函数只提供 store → field 同步的 effect 构造器与行号列的点击处理器。
 *
 * **没有 hover 处理器**：行号槽的可点击性提示是纯 CSS（`:hover` 变亮），不写状态 ——
 * 写状态就会在鼠标移动时改 marker，进而重排格子里的节点（抖动之源）。
 * `setBreakpointHoverLine` / `clearBreakpointHoverLine` 仍保留给旧的
 * `breakpointContribution`（贡献接口的参考实现 + 共存测试载体，生产不装配）。
 */
export function useBreakpointGutter(
  projectId: ProjectId | null,
  filePath: string | null,
): {
  syncEffect: BreakpointSyncEffect;
  /** Toggle BP at line.from — wire into FileViewer lineNumbers mousedown. */
  onLineNumberClick: (view: EditorView, lineFrom: number) => boolean;
} {
  const toggleBreakpoint = useDebugStore((s) => s.toggleBreakpoint);

  const onToggle = useCallback(
    (line: number) => {
      if (!projectId || !filePath) return;
      void toggleBreakpoint(projectId, filePath, line);
    },
    [projectId, filePath, toggleBreakpoint],
  );

  return useMemo(() => {
    const handlers = {
      onLineNumberClick: (view: EditorView, lineFrom: number) =>
        toggleBreakpointAt(view, lineFrom, (line) => onToggle(line)),
    };

    return {
      syncEffect: syncEffectOf,
      ...handlers,
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId, filePath, onToggle]);
}
