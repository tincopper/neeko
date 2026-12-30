// @vitest-environment node
import { rustLanguage } from '@codemirror/lang-rust';
import { describe, expect, it } from 'vitest';

import { findImplHeaderTrait } from '../implHeader';

/**
 * 夹具用**真实 Rust 语法**解析（`rustLanguage.parser`，与编辑器同一份语法），
 * 断言定位到的是 trait 名本身而不是 `impl` 头里的其他标识符。
 */
function traitTextAt(src: string, needle: string): string | null {
  const pos = src.indexOf(needle);
  if (pos < 0) throw new Error(`夹具缺少锚点 ${needle}`);
  const tree = rustLanguage.parser.parse(src);
  const range = findImplHeaderTrait(tree, pos, (from, to) => src.slice(from, to));
  return range ? src.slice(range.from, range.to) : null;
}

describe('findImplHeaderTrait — impl 头部的 trait 名定位', () => {
  it('光标在 impl 方法体内 → 定位到 trait 名（不是类型名）', () => {
    const src = ['impl Greeter for English {', '    fn greet(&self) {}', '}'].join('\n');
    expect(traitTextAt(src, 'fn greet')).toBe('Greeter');
  });

  it('光标在 `for` 关键字上同样命中', () => {
    const src = 'impl Greeter for English {}';
    expect(traitTextAt(src, 'for English')).toBe('Greeter');
  });

  it('光标在 impl 关键字上命中', () => {
    const src = 'impl Greeter for English {}';
    expect(traitTextAt(src, 'impl')).toBe('Greeter');
  });

  it('路径形式的 trait → 取最后一段（`std::fmt::Display` → `Display`）', () => {
    const src = 'impl std::fmt::Display for Foo {\n    fn fmt(&self) {}\n}';
    expect(traitTextAt(src, 'fn fmt')).toBe('Display');
  });

  it('带泛型参数的 trait → 取路径名（`Greeter<T>` → `Greeter`）', () => {
    const src = 'impl<T> Greeter<T> for English<T> {\n    fn greet(&self) {}\n}';
    expect(traitTextAt(src, 'fn greet')).toBe('Greeter');
  });

  it('inherent impl（无 trait）→ null（没有反向目标）', () => {
    const src = 'impl English {\n    fn new() -> Self { English {} }\n}';
    expect(traitTextAt(src, 'fn new')).toBeNull();
  });

  it('不在任何 impl 内 → null', () => {
    const src = 'fn main() {\n    println!("hi");\n}';
    expect(traitTextAt(src, 'println')).toBeNull();
  });

  it('函数体内的嵌套 impl → 取最近的 impl 项', () => {
    const src = [
      'fn f() {',
      '    impl Greeter for English {',
      '        fn greet(&self) {}',
      '    }',
      '}',
    ].join('\n');
    expect(traitTextAt(src, 'fn greet')).toBe('Greeter');
  });

  it('带引用的实现类型不影响 trait 名（`impl Greeter for &mut English`）', () => {
    const src = 'impl Greeter for &mut English {\n    fn greet(&self) {}\n}';
    expect(traitTextAt(src, 'fn greet')).toBe('Greeter');
  });

  it('返回区间是标识符本身（不含空白与 `for`）', () => {
    const src = 'impl Greeter for English {}';
    const tree = rustLanguage.parser.parse(src);
    const range = findImplHeaderTrait(tree, src.indexOf('English'), (from, to) =>
      src.slice(from, to),
    );
    expect(range).not.toBeNull();
    expect(src.slice(range!.from, range!.to)).toBe('Greeter');
    expect(src.slice(range!.from - 1, range!.from)).toBe(' ');
    expect(src.slice(range!.to, range!.to + 1)).toBe(' ');
  });
});
