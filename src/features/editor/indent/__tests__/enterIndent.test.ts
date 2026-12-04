/**
 * 回车缩进（结构兜底）：语法包没有缩进规则时，按 VSCode 式结构规则计算新行缩进。
 *
 * 语法规则存在时（Java/Go/Rust/TS…）本命令应完全委托 CM 原生 `insertNewlineAndIndent`，
 * 行为不变；只有 `getIndentation` 返回 null（legacy-modes / 无语法文件）才走兜底。
 */
import { history, undo } from '@codemirror/commands';
import { EditorSelection, EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { afterEach, describe, expect, it } from 'vitest';

import { insertNewlineWithStructuralIndent } from '@/features/editor/indent/enterIndent';
import { INDENT_COMPARTMENT, indentConfigOf } from '@/features/editor/indent/indentExtension';

const views: EditorView[] = [];

function makeView(doc: string, cursor: number, unit: 'space2' | 'space4' | 'tab' = 'space2') {
  const config =
    unit === 'tab'
      ? { kind: 'tab' as const }
      : { kind: 'space' as const, width: unit === 'space4' ? 4 : 2 };
  const view = new EditorView({
    state: EditorState.create({
      doc,
      selection: EditorSelection.cursor(cursor),
      extensions: [
        // 产品装配里由其它扩展提供；本测试单独构造 EditorView，需显式开启。
        history(),
        EditorState.allowMultipleSelections.of(true),
        INDENT_COMPARTMENT.of(indentConfigOf(config)),
      ],
    }),
  });
  views.push(view);
  return view;
}

function lines(view: EditorView): string[] {
  return view.state.doc.toString().split('\n');
}

afterEach(() => {
  for (const v of views.splice(0)) v.destroy();
});

describe('insertNewlineWithStructuralIndent — 无语法文件（C4）', () => {
  it('上一行以 { 结尾 → 新行 +1 个单位（2 空格）', () => {
    const doc = 'function f() {';
    const view = makeView(doc, doc.length);

    insertNewlineWithStructuralIndent(view);

    expect(lines(view)).toEqual(['function f() {', '  ']);
  });

  it('上一行以 ( 或 [ 结尾 → +1 个单位', () => {
    const docParen = 'call(';
    const viewParen = makeView(docParen, docParen.length);
    insertNewlineWithStructuralIndent(viewParen);
    expect(lines(viewParen)[1]).toBe('  ');

    const docBracket = 'const xs = [';
    const viewBracket = makeView(docBracket, docBracket.length);
    insertNewlineWithStructuralIndent(viewBracket);
    expect(lines(viewBracket)[1]).toBe('  ');
  });

  it('同级语句后回车 → 保持当前缩进', () => {
    const doc = '    bar();';
    const view = makeView(doc, doc.length, 'space4');

    insertNewlineWithStructuralIndent(view);

    expect(lines(view)).toEqual(['    bar();', '    ']);
  });

  it('光标在 } 前 → 新行与闭合符对齐', () => {
    const doc = '    }';
    const view = makeView(doc, 4, 'space4');

    insertNewlineWithStructuralIndent(view);

    expect(lines(view)).toEqual(['    ', '    }']);
  });

  it('Tab 单位文件：{ 后回车 +1 Tab', () => {
    const doc = 'func f() {';
    const view = makeView(doc, doc.length, 'tab');

    insertNewlineWithStructuralIndent(view);

    expect(lines(view)[1]).toBe('\t');
  });

  it('嵌套层级：在已缩进的 { 后回车继续 +1', () => {
    const doc = ['if (x) {', '    if (y) {'].join('\n');
    const view = makeView(doc, doc.length, 'space4');

    insertNewlineWithStructuralIndent(view);

    expect(lines(view)[2]).toBe('        ');
  });

  it('多光标：每个光标各自按所在行计算', () => {
    const doc = 'a {\nb {';
    const view = makeView(doc, 0, 'space2');
    view.dispatch({
      selection: EditorSelection.create([EditorSelection.cursor(3), EditorSelection.cursor(7)]),
    });

    insertNewlineWithStructuralIndent(view);

    // 每个 `{` 后的新行各补一级（2 空格）
    expect(lines(view)).toEqual(['a {', '  ', 'b {', '  ']);
  });

  it('有选区时回车替换选区', () => {
    const doc = 'a {\nold';
    const view = makeView(doc, 0, 'space2');
    view.dispatch({ selection: EditorSelection.single(0, 4) });

    insertNewlineWithStructuralIndent(view);

    // 选区起点在行首（`before` 为空）→ 新行不额外缩进；选区被替换、后续内容保留。
    expect(lines(view)).toEqual(['', 'old']);
  });

  it('可撤销（单个事务）', () => {
    const doc = 'a {';
    const view = makeView(doc, doc.length);
    insertNewlineWithStructuralIndent(view);
    expect(lines(view)).toEqual(['a {', '  ']);

    undo({
      state: view.state,
      dispatch: (tr) => view.dispatch(tr),
    });

    expect(view.state.doc.toString()).toBe('a {');
  });
});

describe('insertNewlineWithStructuralIndent — 语法优先（C4 回归）', () => {
  it('Java（有语法规则）→ 委托原生 insertNewlineAndIndent，缩进与改造前一致', async () => {
    const { java } = await import('@codemirror/lang-java');
    const doc = 'class A {\n    void f() {\n        int x = 1;';
    const cursor = doc.length;
    const view = new EditorView({
      state: EditorState.create({
        doc,
        selection: EditorSelection.cursor(cursor),
        extensions: [java(), INDENT_COMPARTMENT.of(indentConfigOf({ kind: 'space', width: 4 }))],
      }),
    });
    views.push(view);

    insertNewlineWithStructuralIndent(view);

    // 方法体内语句层级 = 8 空格（与 CM 原生一致，不是「当前行缩进 + 一级」的兜底）
    expect(lines(view)[3]).toBe('        ');
  });

  it('Go（Tab 语法规则）→ 委托原生，新行为 1 个 Tab', async () => {
    const { go } = await import('@codemirror/lang-go');
    const doc = 'package main\n\nfunc f() {\n\tfoo()';
    const cursor = doc.length;
    const view = new EditorView({
      state: EditorState.create({
        doc,
        selection: EditorSelection.cursor(cursor),
        extensions: [go(), INDENT_COMPARTMENT.of(indentConfigOf({ kind: 'tab' }))],
      }),
    });
    views.push(view);

    insertNewlineWithStructuralIndent(view);

    expect(lines(view)[4]).toBe('\t');
  });
});
