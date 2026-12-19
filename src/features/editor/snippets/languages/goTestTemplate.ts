/**
 * Go 表格驱动测试模板（GoLand 风格）。
 *
 * 从 Lezer AST 读取当前文件顶层函数签名，生成：
 * - `type args struct { ... }`（有参数时）
 * - `tests := []struct { name string; args args; want ...; wantErr bool }{ ... }`
 * - `for _, tt := range tests { t.Run(...) }`，含 `got`/`err` 断言
 *
 * 无目标函数时退化为只有 `name` 字段的通用表格骨架。
 */
import { ensureSyntaxTree, syntaxTree } from '@codemirror/language';
import type { EditorState } from '@codemirror/state';

export interface GoParamField {
  fieldName: string;
  fieldType: string;
  variadic: boolean;
}

export interface GoTestTarget {
  name: string;
  params: GoParamField[];
  returns: string[];
}

interface AstNode {
  type: { name: string };
  from: number;
  to: number;
  firstChild: AstNode | null;
  nextSibling: AstNode | null;
}

function parseParameters(state: EditorState, paramsNode: AstNode): GoParamField[] {
  const fields: GoParamField[] = [];
  for (let child = paramsNode.firstChild; child; child = child.nextSibling) {
    if (child.type.name !== 'Parameter') continue;
    const names: string[] = [];
    let lastDefNameEnd = child.from;
    for (let c = child.firstChild; c; c = c.nextSibling) {
      if (c.type.name === 'DefName') {
        names.push(state.doc.sliceString(c.from, c.to));
        lastDefNameEnd = c.to;
      }
    }
    const rawType = state.doc.sliceString(lastDefNameEnd, child.to).trim();
    const typeText = rawType || state.doc.sliceString(child.from, child.to).trim();
    if (!typeText) continue;
    const variadic = typeText.startsWith('...');
    const fieldType = variadic ? `[]${typeText.slice(3).trim()}` : typeText;
    if (names.length === 0) {
      fields.push({ fieldName: `arg${fields.length}`, fieldType, variadic });
      continue;
    }
    for (const name of names) {
      fields.push({
        fieldName: name === '_' ? `arg${fields.length}` : name,
        fieldType,
        variadic,
      });
    }
  }
  return fields;
}

function parseReturns(state: EditorState, fnNode: AstNode): string[] {
  const returns: string[] = [];
  let seenParams = false;
  for (let child = fnNode.firstChild; child; child = child.nextSibling) {
    if (child.type.name === 'Parameters') {
      if (!seenParams) {
        seenParams = true;
        continue;
      }
      for (const field of parseParameters(state, child)) returns.push(field.fieldType);
      continue;
    }
    if (!seenParams || child.type.name === 'Block') continue;
    const text = state.doc.sliceString(child.from, child.to).trim();
    if (text) returns.push(text);
  }
  return returns;
}

function parseTarget(state: EditorState, node: AstNode): GoTestTarget | null {
  let name = '';
  let params: GoParamField[] = [];
  let seenParams = false;
  for (let child = node.firstChild; child; child = child.nextSibling) {
    if (child.type.name === 'DefName' && !name) {
      name = state.doc.sliceString(child.from, child.to);
    } else if (child.type.name === 'Parameters' && !seenParams) {
      seenParams = true;
      params = parseParameters(state, child);
    }
  }
  if (!name) return null;
  return { name, params, returns: parseReturns(state, node) };
}

export function goTestNameForFunction(name: string): string {
  return `Test${name.charAt(0).toUpperCase()}${name.slice(1)}`;
}

export function collectGoTestTargets(state: EditorState): GoTestTarget[] {
  const tree = ensureSyntaxTree(state, state.doc.length, 50) ?? syntaxTree(state);
  const targets: GoTestTarget[] = [];
  for (let node = tree.topNode.firstChild; node; node = node.nextSibling) {
    if (node.type.name !== 'FunctionDecl') continue;
    const target = parseTarget(state, node);
    if (!target || !/^[A-Za-z]/.test(target.name)) continue;
    if (target.name === 'main' || target.name === 'init') continue;
    if (/^(Test|Benchmark|Example|Fuzz)/.test(target.name)) continue;
    targets.push(target);
  }
  return targets;
}

interface ReturnField {
  field: string;
  fieldType: string;
  variable: string;
  isError: boolean;
}

function returnFields(returns: string[]): ReturnField[] {
  let nonErrorIndex = 0;
  let errorIndex = 0;
  return returns.map((type) => {
    if (type === 'error') {
      const index = errorIndex++;
      return {
        field: index === 0 ? 'wantErr' : `wantErr${index + 1}`,
        fieldType: 'bool',
        variable: index === 0 ? 'err' : `err${index + 1}`,
        isError: true,
      };
    }
    const index = nonErrorIndex++;
    return {
      field: index === 0 ? 'want' : `want${index + 1}`,
      fieldType: type,
      variable: index === 0 ? 'got' : `got${index + 1}`,
      isError: false,
    };
  });
}

function callArgs(params: GoParamField[]): string {
  return params
    .map((p) => (p.variadic ? `tt.args.${p.fieldName}...` : `tt.args.${p.fieldName}`))
    .join(', ');
}

export function buildGoTestSnippet(target: GoTestTarget): string {
  const fields = returnFields(target.returns);
  const args = callArgs(target.params);
  const lines: string[] = [`func ${goTestNameForFunction(target.name)}(t *testing.T) {`];

  if (target.params.length > 0) {
    lines.push('\ttype args struct {');
    for (const param of target.params) {
      lines.push(`\t\t${param.fieldName} ${param.fieldType}`);
    }
    lines.push('\t}');
  }

  lines.push('\ttests := []struct {');
  lines.push('\t\tname string');
  if (target.params.length > 0) lines.push('\t\targs args');
  for (const field of fields) lines.push(`\t\t${field.field} ${field.fieldType}`);
  lines.push('\t}{');
  lines.push('\t\t// TODO: Add test cases.');
  lines.push('\t\t${1}');
  lines.push('\t}');
  lines.push('\tfor _, tt := range tests {');
  lines.push('\t\tt.Run(tt.name, func(t *testing.T) {');

  if (fields.length === 0) {
    lines.push(`\t\t\t${target.name}(${args})`);
  } else {
    lines.push(`\t\t\t${fields.map((f) => f.variable).join(', ')} := ${target.name}(${args})`);
    for (const field of fields.filter((f) => f.isError)) {
      lines.push(`\t\t\tif (${field.variable} != nil) != tt.${field.field} {`);
      lines.push(
        `\t\t\t\tt.Errorf("${target.name}() error = %v, wantErr %v", ${field.variable}, tt.${field.field})`,
      );
      lines.push('\t\t\t\treturn');
      lines.push('\t\t\t}');
    }
    for (const field of fields.filter((f) => !f.isError)) {
      lines.push(`\t\t\tif ${field.variable} != tt.${field.field} {`);
      lines.push(
        `\t\t\t\tt.Errorf("${target.name}() = %v, want %v", ${field.variable}, tt.${field.field})`,
      );
      lines.push('\t\t\t}');
    }
  }

  lines.push('\t\t})');
  lines.push('\t}');
  lines.push('}');
  return lines.join('\n');
}

export function buildGenericGoTestSnippet(testName: string | null): string {
  const header = testName
    ? `func ${testName}(t *testing.T) {`
    : 'func ${1:TestXxx}(t *testing.T) {';
  const casePlaceholder = testName ? '${1}' : '${2}';
  return [
    header,
    '\ttests := []struct {',
    '\t\tname string',
    '\t}{',
    '\t\t// TODO: Add test cases.',
    `\t\t${casePlaceholder}`,
    '\t}',
    '\tfor _, tt := range tests {',
    '\t\tt.Run(tt.name, func(t *testing.T) {',
    '\t\t})',
    '\t}',
    '}',
  ].join('\n');
}
