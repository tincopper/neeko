/**
 * 语言感知的 Enter 行为：块注释闭合、行注释续行、括号块拆行。
 *
 * 只处理光标所在行的局部结构；其余换行/缩进仍由 `enterIndent.ts` 的语法优先
 * 逻辑处理。语言差异全部来自 `commentTokensForFile` 的数据表。
 */
import { indentString, indentUnit } from '@codemirror/language';
import { EditorSelection, countColumn } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';

import { commentTokensForFile, type CommentTokens } from '../language/commentTokens';
import { documentFileName } from '../language/documentFile';

const BRACKET_PAIRS: readonly (readonly [string, string])[] = [
  ['{', '}'],
  ['(', ')'],
  ['[', ']'],
];

function leadingWhitespace(text: string): string {
  return /^[ \t]*/.exec(text)?.[0] ?? '';
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** 行内出现未闭合的引号（保守判断：字符串里的 `/*` 不触发注释补全）。 */
function hasOddQuote(text: string): boolean {
  let single = 0;
  let double = 0;
  let backtick = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '\\') {
      i++;
      continue;
    }
    if (ch === "'") single++;
    else if (ch === '"') double++;
    else if (ch === '`') backtick++;
  }
  return single % 2 === 1 || double % 2 === 1 || backtick % 2 === 1;
}

function isLineCommentPrefix(before: string, tokens: CommentTokens): boolean {
  const trimmed = before.trimStart();
  return tokens.lineMarkers.some((marker) => trimmed.startsWith(marker));
}

function insertWithCursor(view: EditorView, from: number, insert: string, cursor: number): boolean {
  view.dispatch({
    changes: { from, to: from, insert },
    selection: EditorSelection.cursor(cursor),
    scrollIntoView: true,
    userEvent: 'input',
  });
  return true;
}

function tryBlockComment(view: EditorView, tokens: CommentTokens): boolean {
  if (!tokens.blockOpen || !tokens.blockClose) return false;
  const { state } = view;
  const main = state.selection.main;
  if (!main.empty) return false;

  const line = state.doc.lineAt(main.from);
  const before = state.doc.sliceString(line.from, main.from);
  const after = state.doc.sliceString(main.from, line.to);
  if (after.trim() !== '') return false;
  if (isLineCommentPrefix(before, tokens) || hasOddQuote(before)) return false;

  const open = tokens.blockOpen;
  const openPattern = new RegExp(`${escapeRegExp(open)}\\*?$`);
  if (!openPattern.test(before)) return false;

  const indent = leadingWhitespace(before);
  const isDoc = before.endsWith(`${open}*`);
  if (isDoc) {
    const middle = `${indent} * `;
    const insert = `\n${middle}\n${indent} ${tokens.blockClose}`;
    return insertWithCursor(view, main.from, insert, main.from + 1 + middle.length);
  }
  const insert = `\n${indent}\n${indent}${tokens.blockClose}`;
  return insertWithCursor(view, main.from, insert, main.from + 1 + indent.length);
}

function tryLineCommentContinuation(view: EditorView, tokens: CommentTokens): boolean {
  if (tokens.lineMarkers.length === 0) return false;
  const { state } = view;
  const main = state.selection.main;
  if (!main.empty) return false;

  const line = state.doc.lineAt(main.from);
  const before = state.doc.sliceString(line.from, main.from);
  const after = state.doc.sliceString(main.from, line.to);
  if (after.trim() !== '') return false;

  const indent = leadingWhitespace(before);
  const body = before.slice(indent.length);
  const marker = tokens.lineMarkers.find((candidate) => body.startsWith(candidate));
  if (!marker) return false;

  const insert = `\n${indent}${marker} `;
  return insertWithCursor(view, main.from, insert, main.from + insert.length);
}

function tryBracketBlock(view: EditorView): boolean {
  const { state } = view;
  const main = state.selection.main;
  if (!main.empty) return false;

  const line = state.doc.lineAt(main.from);
  const before = state.doc.sliceString(line.from, main.from);
  const after = state.doc.sliceString(main.from, line.to);
  const pair = BRACKET_PAIRS.find(
    ([open, close]) => before.trimEnd().endsWith(open) && after.startsWith(close),
  );
  if (!pair) return false;

  const unit = state.facet(indentUnit);
  const unitWidth = unit === '\t' ? state.tabSize : unit.length;
  const baseIndent = leadingWhitespace(before);
  const baseColumn = countColumn(baseIndent, state.tabSize);
  const inner = indentString(state, baseColumn + unitWidth);
  const closing = indentString(state, baseColumn);
  const insert = `\n${inner}\n${closing}`;
  return insertWithCursor(view, main.from, insert, main.from + 1 + inner.length);
}

/**
 * 处理 Enter 的语言相关特例；返回 `false` 时交给普通缩进/换行逻辑。
 */
export function insertLanguageAwareNewline(view: EditorView): boolean {
  const tokens = commentTokensForFile(view.state.facet(documentFileName));
  if (tokens) {
    if (tryBlockComment(view, tokens)) return true;
    if (tryLineCommentContinuation(view, tokens)) return true;
  }
  return tryBracketBlock(view);
}
