import { closeBrackets, insertBracket } from '@codemirror/autocomplete';
import { go } from '@codemirror/lang-go';
import { javascript } from '@codemirror/lang-javascript';
import { EditorSelection, EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { afterEach, describe, expect, it } from 'vitest';

import { insertNewlineWithStructuralIndent } from '@/features/editor/indent/enterIndent';
import { INDENT_COMPARTMENT, indentConfigOf } from '@/features/editor/indent/indentExtension';
import { documentFileName } from '@/features/editor/language/documentFile';

const views: EditorView[] = [];

function makeView(
  doc: string,
  cursor: number,
  fileName: string,
  options: {
    extensions?: import('@codemirror/state').Extension[];
    unit?: 'tab' | 'space2' | 'space4';
  } = {},
) {
  const unit =
    options.unit === 'tab'
      ? { kind: 'tab' as const }
      : { kind: 'space' as const, width: options.unit === 'space4' ? 4 : 2 };
  const view = new EditorView({
    state: EditorState.create({
      doc,
      selection: EditorSelection.cursor(cursor),
      extensions: [
        documentFileName.of(fileName),
        INDENT_COMPARTMENT.of(indentConfigOf(unit)),
        ...(options.extensions ?? []),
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
  for (const view of views.splice(0)) view.destroy();
});

describe('insertLanguageAwareNewline — 块注释', () => {
  it('Go：/* 后回车补全 */，光标落在中间内容行', () => {
    const doc = 'func f() {\n\t/*';
    const view = makeView(doc, doc.length, 'main.go', { unit: 'tab' });

    insertNewlineWithStructuralIndent(view);

    expect(lines(view)).toEqual(['func f() {', '\t/*', '\t', '\t*/']);
    expect(view.state.selection.main.head).toBe(doc.length + '\n\t'.length);
  });

  it('Java：/** 后回车生成 Javadoc 中间行与闭合行', () => {
    const doc = '    /**';
    const view = makeView(doc, doc.length, 'A.java', { unit: 'space4' });

    insertNewlineWithStructuralIndent(view);

    expect(lines(view)).toEqual(['    /**', '     * ', '     */']);
    expect(view.state.selection.main.head).toBe(doc.length + '\n     * '.length);
  });

  it('已有 */ 时不重复插入闭合符', () => {
    const doc = '/*|*/'.replace('|', '');
    const view = makeView(doc, 2, 'a.ts');

    insertNewlineWithStructuralIndent(view);

    expect(view.state.doc.toString()).toBe('/*\n*/');
  });

  it('字符串里的 /* 不触发块注释补全', () => {
    const doc = 'const s = "/*';
    const view = makeView(doc, doc.length, 'a.ts');

    insertNewlineWithStructuralIndent(view);

    expect(view.state.doc.toString()).not.toContain('*/');
  });

  it('行注释里的 /* 不触发块注释补全', () => {
    const doc = '// /*';
    const view = makeView(doc, doc.length, 'a.ts');

    insertNewlineWithStructuralIndent(view);

    expect(view.state.doc.toString()).not.toContain('*/');
    expect(lines(view)).toEqual(['// /*', '// ']);
  });
});

describe('insertLanguageAwareNewline — 行注释续行', () => {
  it('TS：// 注释后回车保留缩进和前缀', () => {
    const doc = '  // note';
    const view = makeView(doc, doc.length, 'a.ts');

    insertNewlineWithStructuralIndent(view);

    expect(lines(view)).toEqual(['  // note', '  // ']);
  });

  it('Python：# 注释后回车保留前缀', () => {
    const doc = '# note';
    const view = makeView(doc, doc.length, 'a.py');

    insertNewlineWithStructuralIndent(view);

    expect(lines(view)).toEqual(['# note', '# ']);
  });

  it('Rust：/// 文档注释续行使用 ///', () => {
    const doc = '/// doc';
    const view = makeView(doc, doc.length, 'lib.rs', { unit: 'space4' });

    insertNewlineWithStructuralIndent(view);

    expect(lines(view)).toEqual(['/// doc', '/// ']);
  });
});

describe('insertLanguageAwareNewline — 括号块拆行', () => {
  it('Go：func xxx() {} 光标在中间，回车拆成三行并缩进', () => {
    const doc = 'func xxx() {}';
    const view = makeView(doc, doc.indexOf('{') + 1, 'main.go', { unit: 'tab' });

    insertNewlineWithStructuralIndent(view);

    expect(lines(view)).toEqual(['func xxx() {', '\t', '}']);
    expect(view.state.selection.main.head).toBe(doc.indexOf('{') + 1 + '\n\t'.length);
  });

  it('TS：{} 拆行使用 2 空格缩进', () => {
    const doc = 'function f() {}';
    const view = makeView(doc, doc.indexOf('{') + 1, 'a.ts', { unit: 'space2' });

    insertNewlineWithStructuralIndent(view);

    expect(lines(view)).toEqual(['function f() {', '  ', '}']);
  });

  it('真实输入路径：Go 文件输入 { 自动补 }，再回车拆行', () => {
    const doc = 'func xxx() ';
    const view = makeView(doc, doc.length, 'main.go', {
      unit: 'tab',
      extensions: [go(), closeBrackets()],
    });

    const tr = insertBracket(view.state, '{');
    expect(tr).not.toBeNull();
    view.dispatch(tr!);
    expect(view.state.doc.toString()).toBe('func xxx() {}');

    insertNewlineWithStructuralIndent(view);

    expect(lines(view)).toEqual(['func xxx() {', '\t', '}']);
  });

  it('TS 文件：已有闭合符不重复生成', () => {
    const doc = 'function f() {}';
    const view = makeView(doc, doc.indexOf('{') + 1, 'a.ts', {
      unit: 'space2',
      extensions: [javascript()],
    });

    insertNewlineWithStructuralIndent(view);

    expect(view.state.doc.toString().match(/\}/g)).toHaveLength(1);
  });
});
