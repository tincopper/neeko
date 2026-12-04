/**
 * C3 端到端：缩进单位真的决定「回车后的新行缩进」。
 *
 * 前面几层只验证了检测结果与 facet 值；这里用真实 Java 语言包跑一次
 * `insertNewlineAndIndent`，证明用户可见行为与 VSCode / IDEA 一致
 * （4 空格 Java 文件回车得到 4 空格，而不是默认的 2 空格）。
 */
import { insertNewlineAndIndent } from '@codemirror/commands';
import { java } from '@codemirror/lang-java';
import { indentUnit } from '@codemirror/language';
import { EditorSelection, EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { afterEach, describe, expect, it } from 'vitest';

import { INDENT_COMPARTMENT, indentConfigOf } from '@/features/editor/indent/indentExtension';
import { indentUnitOf } from '@/features/editor/indent/languageIndent';

const views: EditorView[] = [];

afterEach(() => {
  for (const view of views.splice(0)) view.destroy();
});

function makeViewOf(filePath: string, doc: string, cursor: number) {
  const unit = indentUnitOf(filePath, doc);
  const state = EditorState.create({
    doc,
    selection: EditorSelection.cursor(cursor),
    extensions: [java(), INDENT_COMPARTMENT.of(indentConfigOf(unit))],
  });
  const view = new EditorView({ state });
  views.push(view);
  return { view, unit };
}

describe('回车缩进（C3 端到端）', () => {
  it('4 空格 Java 文件：在方法体内回车，新行缩进 4 空格', () => {
    const doc = ['class A {', '    void f() {', '        int x = 1;', '    }', '}'].join('\n');
    // 光标放在 `int x = 1;` 行末
    const cursor = doc.indexOf('int x = 1;') + 'int x = 1;'.length;
    const { view, unit } = makeViewOf('/a/A.java', doc, cursor);

    expect(unit).toEqual({ kind: 'space', width: 4 });
    expect(view.state.facet(indentUnit)).toBe('    ');

    insertNewlineAndIndent(view);

    const lines = view.state.doc.toString().split('\n');
    const created = lines[lines.indexOf('        int x = 1;') + 1];
    // 方法体内语句层级 = 8 空格（4 空格单位的双层）
    expect(created).toBe(' '.repeat(8));
  });

  it('2 空格 TS 风格文件：回车缩进 4（2 的倍数，不是 8）', () => {
    const doc = ['function f() {', '  if (x) {', '    g();', '  }', '}'].join('\n');
    const cursor = doc.indexOf('    g();') + '    g();'.length;
    const { view, unit } = makeViewOf('/a/a.ts', doc, cursor);

    expect(unit).toEqual({ kind: 'space', width: 2 });
    expect(view.state.facet(indentUnit)).toBe('  ');

    insertNewlineAndIndent(view);

    const lines = view.state.doc.toString().split('\n');
    const created = lines[lines.indexOf('    g();') + 1];
    expect(created).toBe(' '.repeat(4));
  });
});
