import { insertNewlineAndIndent } from '@codemirror/commands';
import { IndentContext, getIndentation, indentString, indentUnit } from '@codemirror/language';
import { EditorSelection, countColumn } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';

import { insertLanguageAwareNewline } from './enterLanguageRules';

/**
 * 回车缩进（C4）：**语法优先 + 结构兜底**，对齐 VSCode 的 `indentationRules` /
 * IDEA 的格式化模型。
 *
 * - 语法包给出缩进（Java/Go/Rust/TS/JSON/YAML… 的 Lezer `indentNodeProp`）→ 完全委托
 *   `insertNewlineAndIndent`，行为与改造前一致（含括号内 `{|}` 拆行）；
 * - `getIndentation` 返回 `null`（legacy-modes 语言、无语法文件）→ 用 VSCode 式结构规则
 *   计算：上一行以 `{` `(` `[` 结尾 +1 个缩进单位；光标后是 `}` `)` `]` 保持与闭合符对齐；
 *   其余保持当前行缩进。CM 原生的回落是「复制当前行缩进」，这正是「函数体内新建行与
 *   同级代码不对齐」的来源。
 *
 * 缩进单位取 `INDENT_COMPARTMENT` 里的 `indentUnit`（检测 + 语言兜底），与 Tab 命令同源。
 */
export function insertNewlineWithStructuralIndent(view: EditorView): boolean {
  const { state } = view;
  if (state.readOnly) return false;
  if (insertLanguageAwareNewline(view)) return true;

  const main = state.selection.main;
  const syntaxCx = new IndentContext(state, { simulateBreak: main.from });
  if (getIndentation(syntaxCx, main.from) != null) return insertNewlineAndIndent(view);

  const unit = state.facet(indentUnit);
  const unitWidth = unit === '\t' ? state.tabSize : unit.length;

  view.dispatch(
    state.changeByRange((range) => {
      const line = state.doc.lineAt(range.from);
      const lineIndent = countColumn(/^[ \t]*/.exec(line.text)?.[0] ?? '', state.tabSize);
      const before = state.doc.sliceString(line.from, range.from).replace(/[ \t]+$/, '');
      const after = state.doc.sliceString(range.from, line.to);

      let indent = lineIndent;
      const closingAhead = /^[ \t]*[})\]]/.test(after);
      const opensBlock = /[{([]$/.test(before);
      if (!closingAhead && opensBlock) indent = lineIndent + unitWidth;

      const text = '\n' + indentString(state, indent);
      return {
        changes: { from: range.from, to: range.to, insert: text },
        range: EditorSelection.cursor(range.from + text.length),
      };
    }),
  );
  return true;
}
