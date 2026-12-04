/**
 * 缩进扩展（C3）：Tab 语义 + compartment 局部重配。
 *
 * 关键不变量：
 * - 无选区 Tab 在光标处插入并补齐到下一个 tab stop（不是整行右移）；
 * - 有选区 Tab / Shift+Tab 走 indentMore / indentLess；
 * - 缩进单位变化只重配 compartment，不重建整个扩展世界（lint 不丢）。
 */
import { indentUnit } from '@codemirror/language';
import { EditorSelection, EditorState, StateEffect } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { afterEach, describe, expect, it } from 'vitest';

import {
  INDENT_COMPARTMENT,
  indentConfigOf,
  indentTabKeymap,
  insertIndentOrIndentMore,
} from '@/features/editor/indent/indentExtension';

const views: EditorView[] = [];

function makeView(
  doc: string,
  selection?: { from: number; to?: number } | EditorSelection,
  unit = '  ',
) {
  const state = EditorState.create({
    doc,
    selection:
      selection instanceof EditorSelection
        ? selection
        : selection
          ? EditorSelection.single(selection.from, selection.to)
          : undefined,
    extensions: [
      // 多光标是 C3 的另一项能力（multiCursor），测试本命令时显式开启。
      EditorState.allowMultipleSelections.of(true),
      INDENT_COMPARTMENT.of(indentConfigOf({ kind: 'space', width: unit.length })),
    ],
  });
  const view = new EditorView({ state });
  views.push(view);
  return view;
}

afterEach(() => {
  for (const v of views.splice(0)) v.destroy();
});

describe('insertIndentOrIndentMore（C3）', () => {
  it('无选区：插入空格补齐到下一个 tab stop', () => {
    // "ab|c"，列 2，单位 2 → 补 2 个空格到列 4
    const view = makeView('abc', { from: 2 });
    insertIndentOrIndentMore(view);

    expect(view.state.doc.toString()).toBe('ab  c');
    expect(view.state.selection.main.head).toBe(4);
  });

  it('列不在 tab stop：补到最近的下一个 stop', () => {
    // "a|bc"，列 1，单位 2 → 补 1 个空格
    const view = makeView('abc', { from: 1 });
    insertIndentOrIndentMore(view);

    expect(view.state.doc.toString()).toBe('a bc');
    expect(view.state.selection.main.head).toBe(2);
  });

  it('Tab 单位：插入一个制表符', () => {
    const view = makeView('abc', { from: 1 });
    view.dispatch({ effects: INDENT_COMPARTMENT.reconfigure(indentConfigOf({ kind: 'tab' })) });
    insertIndentOrIndentMore(view);

    expect(view.state.doc.toString()).toBe('a\tbc');
  });

  it('多行选区：整块缩进（不插入裸缩进）', () => {
    const view = makeView('a\nb', { from: 0, to: 3 });
    insertIndentOrIndentMore(view);

    expect(view.state.doc.toString()).toBe('  a\n  b');
  });

  it('多光标：每个光标各自补齐', () => {
    const view = makeView(
      'ab\ncd',
      EditorSelection.create([EditorSelection.cursor(1), EditorSelection.cursor(4)]),
    );
    insertIndentOrIndentMore(view);

    expect(view.state.doc.toString()).toBe('a b\nc d');
  });
});

describe('indentConfigOf / compartment（C3）', () => {
  it('空格单位：indentUnit 与 tabSize 同步', () => {
    const state = EditorState.create({
      extensions: [INDENT_COMPARTMENT.of(indentConfigOf({ kind: 'space', width: 4 }))],
    });
    expect(state.facet(indentUnit)).toBe('    ');
    expect(state.tabSize).toBe(4);
  });

  it('Tab 单位：indentUnit 为制表符，tabSize 取显示宽度', () => {
    const state = EditorState.create({
      extensions: [INDENT_COMPARTMENT.of(indentConfigOf({ kind: 'tab' }))],
    });
    expect(state.facet(indentUnit)).toBe('\t');
    expect(state.tabSize).toBe(4);
  });

  it('reconfigure 只替换缩进段：后续输入仍能继续使用新单位', () => {
    const view = makeView('x', { from: 0 });
    view.dispatch({
      effects: StateEffect.appendConfig.of(indentTabKeymap),
    });
    view.dispatch({
      effects: INDENT_COMPARTMENT.reconfigure(indentConfigOf({ kind: 'space', width: 8 })),
    });

    expect(view.state.facet(indentUnit)).toBe('        ');
    insertIndentOrIndentMore(view);
    expect(view.state.doc.toString()).toBe('        x');
  });
});

describe('insertIndentOrIndentMore — 换行边界（CRLF）', () => {
  it('CRLF 输入被 CodeMirror 规范化为 LF：插入不引入 \r、不破坏分行', () => {
    // CM 的 Text 在建模时把 \r\n 折成 \n —— 编辑器内不存在 \r，命令只需按行内列号工作。
    const view = makeView('a\r\nbc', { from: 3 });
    insertIndentOrIndentMore(view);

    expect(view.state.doc.toString()).not.toContain('\r');
    expect(view.state.doc.toString()).toBe('a\nb c');
  });
});
