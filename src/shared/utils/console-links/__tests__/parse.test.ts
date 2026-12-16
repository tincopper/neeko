import { describe, expect, it } from 'vitest';

import { parseConsoleLinks, type ConsoleLinkSpan } from '../parse';

function parse(text: string): ConsoleLinkSpan[] {
  return parseConsoleLinks(text);
}

function expectExactSlice(text: string, links: ConsoleLinkSpan[]): void {
  for (const link of links) {
    expect(text.slice(link.start, link.end)).toBe(link.text);
  }
}

describe('parseConsoleLinks — 通用后缀格式', () => {
  it('path:line:col', () => {
    const text = 'error at src/main.rs:10:2';
    const links = parse(text);
    expect(links).toHaveLength(1);
    expect(links[0]).toMatchObject({
      text: 'src/main.rs:10:2',
      path: 'src/main.rs',
      line: 10,
      column: 2,
      ruleId: 'generic-suffix-colon',
    });
    expectExactSlice(text, links);
  });

  it('path:line', () => {
    const links = parse('failed src/main.rs:10');
    expect(links).toHaveLength(1);
    expect(links[0]).toMatchObject({
      text: 'src/main.rs:10',
      path: 'src/main.rs',
      line: 10,
      column: undefined,
    });
  });

  it.each([
    ['src/main.rs(10,2)', 'src/main.rs(10,2)', 10, 2],
    ['src/main.rs(10, 2)', 'src/main.rs(10, 2)', 10, 2],
    ['src/main.rs(10:2)', 'src/main.rs(10:2)', 10, 2],
    ['src/main.rs[10:2]', 'src/main.rs[10:2]', 10, 2],
    ['src/main.rs(10)', 'src/main.rs(10)', 10, undefined],
    ['src/main.rs[10]', 'src/main.rs[10]', 10, undefined],
  ])('bracket suffix %s', (line, expectedText, expectedLine, expectedCol) => {
    const links = parse(`at ${line} ok`);
    expect(links).toHaveLength(1);
    expect(links[0]).toMatchObject({
      text: expectedText,
      path: 'src/main.rs',
      line: expectedLine,
      column: expectedCol,
      ruleId: 'generic-suffix-bracket',
    });
  });

  it('Windows drive path with suffix', () => {
    const text = 'C:\\repo\\src\\app.ts:12:3: error';
    const links = parse(text);
    expect(links).toHaveLength(1);
    expect(links[0]).toMatchObject({
      text: 'C:\\repo\\src\\app.ts:12:3',
      path: 'C:\\repo\\src\\app.ts',
      line: 12,
      column: 3,
    });
  });
});

describe('parseConsoleLinks — 语言格式', () => {
  it('Go stack trace (tab-indented absolute path + hex offset)', () => {
    const text = '\t/Users/tomgs/ws/LC144PreorderTraversal_test.go:21 +0x30';
    const links = parse(text);
    expect(links).toHaveLength(1);
    expect(links[0]).toMatchObject({
      text: '/Users/tomgs/ws/LC144PreorderTraversal_test.go:21',
      path: '/Users/tomgs/ws/LC144PreorderTraversal_test.go',
      line: 21,
      column: undefined,
    });
    expectExactSlice(text, links);
  });

  it('Rust panic (trailing colon excluded)', () => {
    const text = "thread 'main' panicked at src/main.rs:2:5:";
    const links = parse(text);
    expect(links).toHaveLength(1);
    expect(links[0]).toMatchObject({
      text: 'src/main.rs:2:5',
      path: 'src/main.rs',
      line: 2,
      column: 5,
    });
    expectExactSlice(text, links);
  });

  it('Java stack frame with bare filename', () => {
    const text = '\tat com.foo.Bar.baz(Foo.java:21)';
    const links = parse(text);
    expect(links).toHaveLength(1);
    expect(links[0]).toMatchObject({
      text: 'Foo.java:21',
      path: 'Foo.java',
      line: 21,
      column: undefined,
      ruleId: 'bare-filename-with-line',
    });
    expectExactSlice(text, links);
  });

  it('Java stack frame with line and column', () => {
    const links = parse('at com.foo.Bar.baz(Foo.java:21:3)');
    expect(links).toHaveLength(1);
    expect(links[0]).toMatchObject({
      text: 'Foo.java:21:3',
      path: 'Foo.java',
      line: 21,
      column: 3,
    });
  });

  it('Python traceback (quoted path with spaces, link is path only)', () => {
    const text = '  File "/a b/x.py", line 21, in foo';
    const links = parse(text);
    expect(links).toHaveLength(1);
    expect(links[0]).toMatchObject({
      text: '/a b/x.py',
      path: '/a b/x.py',
      line: 21,
      column: undefined,
      ruleId: 'python-traceback',
    });
    expectExactSlice(text, links);
  });

  it('clang diagnostic', () => {
    const text = "src/a.c:10:3: error: expected ';'";
    const links = parse(text);
    expect(links).toHaveLength(1);
    expect(links[0]).toMatchObject({
      text: 'src/a.c:10:3',
      path: 'src/a.c',
      line: 10,
      column: 3,
    });
  });

  it('MSVC diagnostic', () => {
    const text = 'C:\\repo\\a.c(10,3): error C2065';
    const links = parse(text);
    expect(links).toHaveLength(1);
    expect(links[0]).toMatchObject({
      text: 'C:\\repo\\a.c(10,3)',
      path: 'C:\\repo\\a.c',
      line: 10,
      column: 3,
    });
  });
});

describe('parseConsoleLinks — 无行号路径', () => {
  it.each([
    ['see /repo/src/a.ts for details', '/repo/src/a.ts'],
    ['at ./src/a.ts now', './src/a.ts'],
    ['from ../src/a.ts', '../src/a.ts'],
    ['open src/a.ts please', 'src/a.ts'],
    ['window C:\\repo\\src\\a.ts done', 'C:\\repo\\src\\a.ts'],
  ])('extracts path without suffix: %s', (text, expectedPath) => {
    const links = parse(text);
    expect(links).toHaveLength(1);
    expect(links[0]).toMatchObject({
      text: expectedPath,
      path: expectedPath,
      line: undefined,
      column: undefined,
      ruleId: 'generic-path-no-suffix',
    });
    expectExactSlice(text, links);
  });

  it('trims trailing punctuation', () => {
    expect(parse('check src/a.ts.').map((l) => l.text)).toEqual(['src/a.ts']);
    expect(parse('(see src/a.ts, ok)').map((l) => l.text)).toEqual(['src/a.ts']);
  });
});

describe('parseConsoleLinks — 边界 / 仲裁', () => {
  it('does not link bare filename without line number', () => {
    expect(parse('open Foo.java please')).toEqual([]);
    expect(parse('at pkg(Foo.java)')).toEqual([]);
  });

  it('excludes file paths inside URLs', () => {
    expect(parse('http://example.com/a.ts:12')).toEqual([]);
    expect(parse('https://example.com/x/y.go')).toEqual([]);
    expect(parse('file:///repo/a.ts:1')).toEqual([]);
  });

  it('keeps only the file link when a URL and a path coexist', () => {
    const links = parse('visit https://x.dev/y/z.go then src/a.ts');
    expect(links).toHaveLength(1);
    expect(links[0]).toMatchObject({ text: 'src/a.ts', line: undefined });
  });

  it('higher-priority suffix rule wins over inner bare filename match', () => {
    const text = 'error at src/main.rs:10:2';
    const links = parse(text);
    expect(links).toHaveLength(1);
    expect(links[0].text).toBe('src/main.rs:10:2');
  });

  it('returns multiple non-overlapping links in source order', () => {
    const links = parse('first src/a.ts:1 then /repo/b.go:2');
    expect(links.map((l) => l.text)).toEqual(['src/a.ts:1', '/repo/b.go:2']);
    expect(links[0].start).toBeLessThan(links[1].start);
  });
});
