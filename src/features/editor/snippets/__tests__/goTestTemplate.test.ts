// @vitest-environment node
import { go } from '@codemirror/lang-go';
import { EditorState } from '@codemirror/state';
import { describe, expect, it } from 'vitest';

import {
  buildGenericGoTestSnippet,
  buildGoTestSnippet,
  collectGoTestTargets,
  goTestNameForFunction,
  type GoTestTarget,
} from '@/features/editor/snippets/languages/goTestTemplate';

function stateOf(doc: string): EditorState {
  return EditorState.create({ doc, extensions: [go()] });
}

describe('collectGoTestTargets', () => {
  it('收集顶层可测函数的参数与返回值', () => {
    const targets = collectGoTestTargets(
      stateOf(
        [
          'package foo',
          '',
          'func Add(a, b int) int { return a + b }',
          'func Parse(s string) (int, error) { return 0, nil }',
          'func helper() {}',
          'func TestExisting(t *testing.T) {}',
        ].join('\n'),
      ),
    );
    expect(targets).toEqual([
      {
        name: 'Add',
        params: [
          { fieldName: 'a', fieldType: 'int', variadic: false },
          { fieldName: 'b', fieldType: 'int', variadic: false },
        ],
        returns: ['int'],
      },
      {
        name: 'Parse',
        params: [{ fieldName: 's', fieldType: 'string', variadic: false }],
        returns: ['int', 'error'],
      },
      { name: 'helper', params: [], returns: [] },
    ]);
  });

  it('小写函数生成首字母大写的 TestCreate', () => {
    const targets = collectGoTestTargets(stateOf('package foo\n\nfunc create() {}'));
    expect(targets.map((t) => t.name)).toEqual(['create']);
    expect(goTestNameForFunction('create')).toBe('TestCreate');
    expect(goTestNameForFunction('Create')).toBe('TestCreate');
  });

  it('排除 main / init 与测试类函数', () => {
    const targets = collectGoTestTargets(
      stateOf(
        [
          'package foo',
          '',
          'func main() {}',
          'func init() {}',
          'func TestExisting() {}',
          'func BenchmarkX() {}',
          'func create() {}',
        ].join('\n'),
      ),
    );
    expect(targets.map((t) => t.name)).toEqual(['create']);
  });

  it('支持可变参数与无名参数', () => {
    const [target] = collectGoTestTargets(
      stateOf('package foo\n\nfunc Sum(nums ...int) int { return 0 }'),
    );
    expect(target.params).toEqual([{ fieldName: 'nums', fieldType: '[]int', variadic: true }]);

    const [unnamed] = collectGoTestTargets(
      stateOf('package foo\n\nfunc One(int) int { return 0 }'),
    );
    expect(unnamed.params).toEqual([{ fieldName: 'arg0', fieldType: 'int', variadic: false }]);
  });
});

describe('buildGoTestSnippet', () => {
  const add: GoTestTarget = {
    name: 'Add',
    params: [
      { fieldName: 'a', fieldType: 'int', variadic: false },
      { fieldName: 'b', fieldType: 'int', variadic: false },
    ],
    returns: ['int'],
  };

  it('生成 GoLand 风格的 args / tests / t.Run 表格驱动模板', () => {
    expect(buildGoTestSnippet(add)).toBe(
      [
        'func TestAdd(t *testing.T) {',
        '\ttype args struct {',
        '\t\ta int',
        '\t\tb int',
        '\t}',
        '\ttests := []struct {',
        '\t\tname string',
        '\t\targs args',
        '\t\twant int',
        '\t}{',
        '\t\t// TODO: Add test cases.',
        '\t\t${1}',
        '\t}',
        '\tfor _, tt := range tests {',
        '\t\tt.Run(tt.name, func(t *testing.T) {',
        '\t\t\tgot := Add(tt.args.a, tt.args.b)',
        '\t\t\tif got != tt.want {',
        '\t\t\t\tt.Errorf("Add() = %v, want %v", got, tt.want)',
        '\t\t\t}',
        '\t\t})',
        '\t}',
        '}',
      ].join('\n'),
    );
  });

  it('小写函数生成 TestCreate 函数头与 create() 调用/错误信息', () => {
    const template = buildGoTestSnippet({ name: 'create', params: [], returns: ['int'] });
    expect(template.startsWith('func TestCreate(t *testing.T) {')).toBe(true);
    expect(template).toContain('got := create()');
    expect(template).toContain('t.Errorf("create() = %v, want %v", got, tt.want)');
  });

  it('error 返回值生成 wantErr 断言与提前 return', () => {
    const template = buildGoTestSnippet({
      name: 'Parse',
      params: [{ fieldName: 's', fieldType: 'string', variadic: false }],
      returns: ['int', 'error'],
    });
    expect(template).toContain('\t\twant int\n\t\twantErr bool');
    expect(template).toContain('got, err := Parse(tt.args.s)');
    expect(template).toContain('if (err != nil) != tt.wantErr {');
    expect(template).toContain('t.Errorf("Parse() error = %v, wantErr %v", err, tt.wantErr)');
    expect(template).toContain('\t\t\t\treturn');
  });

  it('无参数无返回值时只生成 name 表与直接调用', () => {
    expect(buildGoTestSnippet({ name: 'Ping', params: [], returns: [] })).toBe(
      [
        'func TestPing(t *testing.T) {',
        '\ttests := []struct {',
        '\t\tname string',
        '\t}{',
        '\t\t// TODO: Add test cases.',
        '\t\t${1}',
        '\t}',
        '\tfor _, tt := range tests {',
        '\t\tt.Run(tt.name, func(t *testing.T) {',
        '\t\t\tPing()',
        '\t\t})',
        '\t}',
        '}',
      ].join('\n'),
    );
  });

  it('可变参数以 tt.args.x... 传入', () => {
    const template = buildGoTestSnippet({
      name: 'Sum',
      params: [{ fieldName: 'nums', fieldType: '[]int', variadic: true }],
      returns: ['int'],
    });
    expect(template).toContain('\t\tnums []int');
    expect(template).toContain('got := Sum(tt.args.nums...)');
  });
});

describe('buildGenericGoTestSnippet', () => {
  it('无目标函数时生成带 name 表的通用骨架', () => {
    const template = buildGenericGoTestSnippet(null);
    expect(template).toContain('func ${1:TestXxx}(t *testing.T) {');
    expect(template).toContain('\ttests := []struct {\n\t\tname string\n\t}{');
    expect(template).toContain('// TODO: Add test cases.');
    expect(template).toContain('t.Run(tt.name, func(t *testing.T) {');
  });

  it('输入了名称时使用固定函数名', () => {
    const template = buildGenericGoTestSnippet('TestFoo');
    expect(template.startsWith('func TestFoo(t *testing.T) {')).toBe(true);
    expect(template).toContain('\t\t${1}');
  });
});
