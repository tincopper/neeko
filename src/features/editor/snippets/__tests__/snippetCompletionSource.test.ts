import { CompletionContext } from '@codemirror/autocomplete';
import { go } from '@codemirror/lang-go';
import { EditorSelection, EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { afterEach, describe, expect, it } from 'vitest';

import { setCodeSnippets } from '@/features/editor/api/codeSnippets';
import { INDENT_COMPARTMENT, indentConfigOf } from '@/features/editor/indent/indentExtension';
import { documentFileName } from '@/features/editor/language/documentFile';
import { createLocalCompletionSource } from '@/features/editor/snippets/snippetCompletionSource';

const source = createLocalCompletionSource();
const views: EditorView[] = [];

function stateOf(
  doc: string,
  fileName: string,
  cursor = doc.length,
  language?: import('@codemirror/state').Extension,
) {
  return EditorState.create({
    doc,
    selection: EditorSelection.cursor(cursor),
    extensions: [documentFileName.of(fileName), ...(language ? [language] : [])],
  });
}

afterEach(() => {
  setCodeSnippets([]);
  for (const view of views.splice(0)) view.destroy();
  document.body.innerHTML = '';
});

describe('createLocalCompletionSource — 用户代码模块', () => {
  it('按语言过滤并跳过 disabled 项', () => {
    setCodeSnippets([
      { id: '1', name: 'Log', prefix: 'log', body: 'console.log($1)', languages: ['typescript'] },
      { id: '2', name: 'Any', prefix: 'any', body: 'x', languages: [] },
      { id: '3', name: 'Py', prefix: 'py', body: 'print($1)', languages: ['python'] },
      {
        id: '4',
        name: 'Off',
        prefix: 'off',
        body: 'off',
        languages: ['typescript'],
        enabled: false,
      },
    ]);
    const state = stateOf('lo', 'a.ts');
    const result = source(new CompletionContext(state, 2, true));

    expect(result).not.toBeNull();
    expect(result!.from).toBe(0);
    expect(result!.to).toBe(2);
    expect(result!.options.map((o) => o.label)).toEqual(['log', 'any']);
  });

  it('显式触发时返回当前语言的全部用户模块', () => {
    setCodeSnippets([
      { id: '1', name: 'Log', prefix: 'log', body: 'console.log($1)', languages: ['typescript'] },
    ]);
    const state = stateOf('', 'a.ts');
    const result = source(new CompletionContext(state, 0, true));
    expect(result?.options.map((o) => o.label)).toEqual(['log']);
  });

  it('非显式触发且无前缀时返回 null', () => {
    setCodeSnippets([{ id: '1', name: 'Log', prefix: 'log', body: 'x' }]);
    const state = stateOf('', 'a.ts');
    expect(source(new CompletionContext(state, 0, false))).toBeNull();
  });

  it('接受用户模块时展开 $1 / $0 占位符并定位到首个字段', () => {
    setCodeSnippets([
      {
        id: '1',
        name: 'Log',
        prefix: 'log',
        body: 'console.log($1)$0',
        languages: ['typescript'],
      },
    ]);
    const state = stateOf('log', 'a.ts');
    const result = source(new CompletionContext(state, 3, false))!;
    const option = result.options[0];
    const view = new EditorView({
      state: EditorState.create({
        doc: 'log',
        selection: EditorSelection.cursor(3),
        extensions: [documentFileName.of('a.ts')],
      }),
      parent: document.body,
    });
    views.push(view);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (option.apply as any)(view, option, result.from, result.to);

    expect(view.state.doc.toString()).toBe('console.log()');
    expect(view.state.selection.main.head).toBe('console.log('.length);
  });
});

describe('createLocalCompletionSource — Go TestXxx 模板', () => {
  const GO_TEST_DOC = [
    'package foo',
    '',
    'func Add(a, b int) int { return a + b }',
    'func helper() {}',
    'func TestAdd(t *testing.T) {}',
    '',
    'Test',
  ].join('\n');

  it('在 _test.go 输入 Test 时提供通用模板与当前文件可测函数候选（含小写函数）', () => {
    const state = stateOf(GO_TEST_DOC, 'foo_test.go', GO_TEST_DOC.length, go());
    const result = source(new CompletionContext(state, GO_TEST_DOC.length, false));

    expect(result).not.toBeNull();
    const labels = result!.options.map((o) => o.label);
    expect(labels).toContain('TestXxx');
    expect(labels).toContain('TestAdd');
    expect(labels).toContain('TestHelper');
  });

  it('xxx_test.go 中只有小写 create 函数时也列出 TestCreate', () => {
    const doc = ['package foo', '', 'func create() {}', '', 'Test'].join('\n');
    const state = stateOf(doc, 'xxx_test.go', doc.length, go());
    const result = source(new CompletionContext(state, doc.length, false));

    const labels = result?.options.map((o) => o.label) ?? [];
    expect(labels).toContain('TestCreate');
    expect(labels).toContain('TestXxx');
  });

  it('普通 .go 文件不提供 Go 测试模板', () => {
    const state = stateOf(GO_TEST_DOC, 'foo.go', GO_TEST_DOC.length, go());
    expect(source(new CompletionContext(state, GO_TEST_DOC.length, false))).toBeNull();
  });

  it('非 Go 文件不提供 Go 测试模板', () => {
    const state = stateOf(GO_TEST_DOC, 'foo.ts', GO_TEST_DOC.length);
    expect(source(new CompletionContext(state, GO_TEST_DOC.length, false))).toBeNull();
  });

  it('输入 TestAdd 时生成 GoLand 风格表格驱动模板', () => {
    const doc = `${GO_TEST_DOC}`;
    const state = stateOf(doc, 'foo_test.go', doc.length, go());
    const result = source(new CompletionContext(state, doc.length, false))!;
    const option = result.options.find((o) => o.label === 'TestAdd')!;
    expect(option).toBeDefined();

    const view = new EditorView({
      state: EditorState.create({
        doc,
        selection: EditorSelection.cursor(doc.length),
        extensions: [
          documentFileName.of('foo_test.go'),
          go(),
          INDENT_COMPARTMENT.of(indentConfigOf({ kind: 'tab' })),
        ],
      }),
      parent: document.body,
    });
    views.push(view);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (option.apply as any)(view, option, result.from, result.to);

    const text = view.state.doc.toString();
    expect(text).toContain('func TestAdd(t *testing.T) {');
    expect(text).toContain('\ttype args struct {\n\t\ta int\n\t\tb int\n\t}');
    expect(text).toContain(
      '\ttests := []struct {\n\t\tname string\n\t\targs args\n\t\twant int\n\t}{',
    );
    expect(text).toContain('// TODO: Add test cases.');
    expect(text).toContain('got := Add(tt.args.a, tt.args.b)');
    expect(text).toContain('if got != tt.want {');
    expect(text).toContain('t.Errorf("Add() = %v, want %v", got, tt.want)');
    expect(text).not.toContain('\nTest\n');
    // 光标落在测试用例表内（${1} 字段）
    const todo = text.lastIndexOf('// TODO: Add test cases.');
    const caseLineStart = text.indexOf('\n', todo) + 1;
    const caseLineEnd = text.indexOf('\n', caseLineStart);
    expect(view.state.selection.main.head).toBe(caseLineEnd);
  });

  it('输入 TestXxx 时提供对应名称的模板候选', () => {
    const doc = `${GO_TEST_DOC}Foo`;
    const state = stateOf(doc, 'foo_test.go', doc.length, go());
    const result = source(new CompletionContext(state, doc.length, false));
    expect(result?.options.map((o) => o.label)).toContain('TestFoo');
  });
});
