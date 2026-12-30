// @vitest-environment node
/**
 * 缩进检测（C3）：从文件现有内容判断「Tab 还是几个空格」，对齐 VSCode 的
 * `detectIndentation` 默认行为。检测不出（证据不足 / 空文件）→ `null`，由语言兜底接管。
 */
import { describe, expect, it } from 'vitest';

import { detectIndent } from '@/features/editor/indent/detectIndent';

const sp = (n: number) => ' '.repeat(n);

describe('detectIndent', () => {
  it('4 空格缩进 → { kind: space, width: 4 }', () => {
    const text = ['class A {', `${sp(4)}void f() {`, `${sp(8)}int x;`, `${sp(4)}}`, '}'].join('\n');
    expect(detectIndent(text)).toEqual({ kind: 'space', width: 4 });
  });

  it('2 空格缩进 → width 2', () => {
    const text = ['function f() {', `${sp(2)}if (x) {`, `${sp(4)}g();`, `${sp(2)}}`, '}'].join(
      '\n',
    );
    expect(detectIndent(text)).toEqual({ kind: 'space', width: 2 });
  });

  it('Tab 缩进 → { kind: tab }', () => {
    const text = ['fn f() {', '\tif x {', '\t\tg();', '\t}', '}'].join('\n');
    expect(detectIndent(text)).toEqual({ kind: 'tab' });
  });

  it('空格行与 Tab 行混合 → 多数决', () => {
    const text = ['fn f() {', '\tif x {', '\t\tg();', '\t}', `${sp(4)}h();`, `${sp(2)}i();`].join(
      '\n',
    );
    expect(detectIndent(text)).toEqual({ kind: 'tab' });
  });

  it('空文件 / 无缩进行 → null（交给语言兜底）', () => {
    expect(detectIndent('')).toBeNull();
    expect(detectIndent('const a = 1;\nconst b = 2;')).toBeNull();
  });

  it('缩进行不足 3 行 → null（证据不足）', () => {
    expect(detectIndent(['a', `${sp(4)}b`, `${sp(8)}c`].join('\n'))).toBeNull();
  });

  it('跳过块注释续行（行首 * 对齐不参与统计）', () => {
    const text = [
      '/**',
      ' * doc',
      ' * more',
      ' */',
      'class A {',
      `${sp(4)}void f() {`,
      `${sp(8)}int x;`,
      `${sp(4)}}`,
      '}',
    ].join('\n');
    expect(detectIndent(text)).toEqual({ kind: 'space', width: 4 });
  });

  it('只采样前 N 行：超过 maxLines 的后续内容不影响判定', () => {
    const head = ['a', `${sp(2)}b`, `${sp(4)}c`, `${sp(2)}d`].join('\n');
    const tail = ['\t'.repeat(1) + 'x', '\t'.repeat(2) + 'y', '\t'.repeat(1) + 'z'].join('\n');
    expect(detectIndent(`${head}\n${tail}`, 4)).toEqual({ kind: 'space', width: 2 });
  });

  it('8 空格缩进 → width 8', () => {
    const text = ['x', `${sp(8)}a`, `${sp(16)}b`, `${sp(8)}c`, `${sp(16)}d`].join('\n');
    expect(detectIndent(text)).toEqual({ kind: 'space', width: 8 });
  });

  it('缩进差不是 2/4/8 时回落到最近的候选', () => {
    const text = ['x', `${sp(3)}a`, `${sp(6)}b`, `${sp(3)}c`].join('\n');
    expect(detectIndent(text)).toEqual({ kind: 'space', width: 2 });
  });

  it('CRLF 行尾不参与缩进统计（\\r 不被当成缩进字符）', () => {
    const text = ['class A {', `${sp(4)}void f() {`, `${sp(8)}int x;`, `${sp(4)}}`, '}'].join(
      '\r\n',
    );
    expect(detectIndent(text)).toEqual({ kind: 'space', width: 4 });
  });

  it('只含空白的行视为空行，不贡献缩进证据', () => {
    const text = ['a', `${sp(2)}b`, sp(6), `${sp(4)}c`, `${sp(2)}d`, `${sp(4)}e`].join('\n');
    expect(detectIndent(text)).toEqual({ kind: 'space', width: 2 });
  });
});

describe('detectIndent — 换行边界（CRLF / CR）', () => {
  it('CRLF 文件按行首缩进检测（行尾 \\r 不参与）', () => {
    const text = ['class A {', `${sp(4)}void f() {`, `${sp(8)}int x;`, `${sp(4)}}`, '}'].join(
      '\r\n',
    );
    expect(detectIndent(text)).toEqual({ kind: 'space', width: 4 });
  });

  it('CRLF + Tab 缩进', () => {
    const text = ['fn f() {', '\tif x {', '\t\tg();', '\t}', '}'].join('\r\n');
    expect(detectIndent(text)).toEqual({ kind: 'tab' });
  });
});
