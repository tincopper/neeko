// @vitest-environment node
/**
 * 断点位置判据：注释行 / 空行不可落断点，有代码的行可以。
 *
 * 判据来源是语言自己的解析结果（`commentNodeNames` 数据表），所以这里覆盖「同一段文本在
 * 不同语言里语义不同」的硬案例：字符串里的 `//` 是代码，块注释中间的行是注释。
 */
import { javascript } from '@codemirror/lang-javascript';
import { ensureSyntaxTree } from '@codemirror/language';
import { EditorState } from '@codemirror/state';
import { describe, expect, it } from 'vitest';

import { documentFileName } from '../documentFile';
import { commentOnlyLines, isRunnableLine } from '../runnableLine';

function stateOf(doc: string, fileName = 'a.ts') {
  return EditorState.create({
    doc,
    extensions: [javascript(), documentFileName.of(fileName)],
  });
}

/** 让语法树可用（`isRunnableLine` 走 `ensureSyntaxTree`，这里先把它跑起来）。 */
function primed(doc: string, fileName = 'a.ts') {
  const state = stateOf(doc, fileName);
  ensureSyntaxTree(state, state.doc.length, 5000);
  return state;
}

describe('isRunnableLine', () => {
  it('有代码的行可以落断点', () => {
    const state = primed('const a = 1;\nfunction f() {}\n');
    expect(isRunnableLine(state, state.doc.line(1).from)).toBe(true);
    expect(isRunnableLine(state, state.doc.line(2).from)).toBe(true);
  });

  it('空行 / 纯空白行不可落断点', () => {
    const state = primed('const a = 1;\n\n   \nconst b = 2;');
    expect(isRunnableLine(state, state.doc.line(2).from)).toBe(false);
    expect(isRunnableLine(state, state.doc.line(3).from)).toBe(false);
  });

  it('整行注释不可落断点（含缩进的注释）', () => {
    const state = primed('const a = 1;\n  // note\nconst b = 2;');
    expect(isRunnableLine(state, state.doc.line(2).from)).toBe(false);
  });

  it('块注释中间的行不可落断点（跨行区间）', () => {
    const state = primed(['const a = 1;', '/*', ' * middle', ' */', 'const b = 2;'].join('\n'));
    // 一次断言整组：块注释的每一行（含跨行中间行）都不可落断点。
    expect([2, 3, 4, 5].map((n) => isRunnableLine(state, state.doc.line(n).from))).toEqual([
      false,
      false,
      false,
      true,
    ]);
  });

  it('字符串里的 // 是代码，不是注释', () => {
    const state = primed('const url = "http://x";\n');
    expect(isRunnableLine(state, state.doc.line(1).from)).toBe(true);
  });

  it('行尾注释不夺走整行的可执行性', () => {
    const state = primed('const a = 1; // note\n');
    expect(isRunnableLine(state, state.doc.line(1).from)).toBe(true);
  });

  it('未支持的语言一律放行（不确定即放行，不误拒）', () => {
    // 无注释数据表 → 不判；空行仍然拒（空行判据不依赖任何语言知识，且必须排在放行之前）。
    const state = primed('whatever\n\n', 'a.unknown');
    expect(isRunnableLine(state, state.doc.line(1).from)).toBe(true);
    expect(isRunnableLine(state, state.doc.line(2).from)).toBe(false);
  });

  it('未装配配置 facet 时不炸（默认空文件名 → 放行）', () => {
    const state = EditorState.create({ doc: 'x', extensions: [javascript()] });
    expect(() => isRunnableLine(state, 0)).not.toThrow();
    expect(isRunnableLine(state, 0)).toBe(true);
  });
});

describe('commentOnlyLines', () => {
  it('只返回整行都是注释的行（空行不算，它不需要提示）', () => {
    const state = primed(
      ['const a = 1;', '// one', '', '/* two', ' three */', 'const b = 2;'].join('\n'),
    );
    expect(commentOnlyLines(state)).toEqual([2, 4, 5]);
  });

  it('行尾注释与字符串内容都不算注释行', () => {
    const state = primed(['const a = 1; // x', 'const u = "http://y";'].join('\n'));
    expect(commentOnlyLines(state)).toEqual([]);
  });

  it('未支持的语言返回空集（不标任何行）', () => {
    const state = primed('// still a comment\n', 'a.unknown');
    expect(commentOnlyLines(state)).toEqual([]);
  });
});
