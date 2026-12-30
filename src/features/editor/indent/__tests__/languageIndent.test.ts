// @vitest-environment node
/**
 * 语言惯例兜底（C3）：检测不出时的缩进单位。语言 id 走 `languageForPath`，
 * 本测试同时锁定「兜底表覆盖的语言」与注册表一致（不造第二份扩展名映射）。
 */
import { describe, expect, it } from 'vitest';

import { fallbackIndentOf, indentUnitOf } from '@/features/editor/indent/languageIndent';

const sp = (n: number) => ' '.repeat(n);

describe('fallbackIndentOf', () => {
  it.each([
    ['/a/B.java', { kind: 'space', width: 4 }],
    ['/a/main.rs', { kind: 'space', width: 4 }],
    ['/a/main.py', { kind: 'space', width: 4 }],
    ['/a/App.kt', { kind: 'space', width: 4 }],
    ['/a/main.c', { kind: 'space', width: 4 }],
    ['/a/main.cpp', { kind: 'space', width: 4 }],
    ['/a/Main.cs', { kind: 'space', width: 4 }],
    ['/a/main.go', { kind: 'tab' }],
    ['/a/Makefile', { kind: 'tab' }],
    ['/a/app.ts', { kind: 'space', width: 2 }],
    ['/a/app.tsx', { kind: 'space', width: 2 }],
    ['/a/data.json', { kind: 'space', width: 2 }],
    ['/a/README.md', { kind: 'space', width: 2 }],
    ['/a/unknown.xyz', { kind: 'space', width: 2 }],
  ])('%s → %j', (path, expected) => {
    expect(fallbackIndentOf(path)).toEqual(expected);
  });
});

describe('indentUnitOf', () => {
  it('文件有明确缩进风格 → 检测结果优先于语言兜底', () => {
    const tabbedJava = ['class A {', '\tvoid f() {', '\t\tint x;', '\t}', '}'].join('\n');
    expect(indentUnitOf('/a/B.java', tabbedJava)).toEqual({ kind: 'tab' });
  });

  it('空文件 → 语言兜底（.py = 4 空格，.ts = 2 空格）', () => {
    expect(indentUnitOf('/a/x.py', '')).toEqual({ kind: 'space', width: 4 });
    expect(indentUnitOf('/a/x.ts', '')).toEqual({ kind: 'space', width: 2 });
  });

  it('检测不出（缩进行不足）→ 语言兜底', () => {
    expect(indentUnitOf('/a/x.go', 'package main\n')).toEqual({ kind: 'tab' });
    expect(indentUnitOf('/a/x.java', 'class A {}')).toEqual({ kind: 'space', width: 4 });
  });

  it('4 空格 Java 检测为 4（与兜底一致，避免"改回 2 空格"）', () => {
    const text = ['class A {', `${sp(4)}void f() {`, `${sp(8)}int x;`, `${sp(4)}}`, '}'].join('\n');
    expect(indentUnitOf('/a/B.java', text)).toEqual({ kind: 'space', width: 4 });
  });
});
