import { acceptCompletion } from '@codemirror/autocomplete';
import { indentLess, indentMore } from '@codemirror/commands';
import { indentUnit } from '@codemirror/language';
import { Compartment, EditorSelection, EditorState, type Extension } from '@codemirror/state';
import { keymap, type EditorView } from '@codemirror/view';

import type { IndentUnit } from './detectIndent';

/**
 * 缩进配置（C3）。
 *
 * 用独立 `Compartment` 承载：缩进单位由文件内容派生，但只在挂载 / 外部写入时变化。
 * 直接把它放进 extensions 数组会触发 `StateEffect.reconfigure` 重建整个扩展世界
 * （lint 等惰性扩展被丢弃）；compartment 只替换这一段。
 */
export const INDENT_COMPARTMENT = new Compartment();

/** Tab 单位时的显示列宽（编辑器惯例）。 */
const TAB_DISPLAY_WIDTH = 4;

export function indentConfigOf(unit: IndentUnit): Extension[] {
  const unitText = unit.kind === 'tab' ? '\t' : ' '.repeat(unit.width);
  return [
    indentUnit.of(unitText),
    EditorState.tabSize.of(unit.kind === 'tab' ? TAB_DISPLAY_WIDTH : unit.width),
  ];
}

/**
 * Tab 键语义（对齐 VSCode / IDEA）：
 * - 补全弹窗打开 → 接受补全（VSCode 默认行为；snippet 字段跳转仍由
 *   `@codemirror/autocomplete` 的 `Prec.highest` 接管，优先级更高）；
 * - 有选区（非空）→ `indentMore`（整块缩进）；
 * - 无选区 → 在光标处插入，补齐到下一个 tab stop。
 *
 * Shift+Tab 一律 `indentLess`。
 */
export function insertIndentOrIndentMore(view: EditorView): boolean {
  const { state } = view;
  if (state.selection.ranges.some((range) => !range.empty)) return indentMore(view);

  const unit = state.facet(indentUnit);
  view.dispatch(
    state.changeByRange((range) => {
      const line = state.doc.lineAt(range.from);
      const column = range.from - line.from;
      const insert =
        unit === '\t' ? '\t' : ' '.repeat(Math.max(1, unit.length - (column % unit.length)));
      return {
        changes: { from: range.from, insert },
        range: EditorSelection.cursor(range.from + insert.length),
      };
    }),
  );
  return true;
}

export const indentTabKeymap: Extension = keymap.of([
  // 补全未打开时 acceptCompletion 返回 false，落到下一条（同一 keymap 内按序尝试）。
  { key: 'Tab', run: acceptCompletion },
  { key: 'Tab', run: insertIndentOrIndentMore, shift: indentLess },
]);
