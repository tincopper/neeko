// @vitest-environment node
/**
 * Git blame 行尾注释的样式契约（`components/editor.css`）。
 *
 * 为什么钉住而不是靠目视：widget 是原生 DOM（不经过 React/Tailwind），漏一条属性就是
 * 可见缺陷 —— 缺 `white-space: nowrap` 会让长行折行、缺 `text-overflow` 会在窄栏直接截断
 * 而无省略号、缺字体角色会退回浏览器默认衬线。同时禁止裸色值：颜色只能走 token
 * （`check_ui_style_tokens` 判据的更窄定点，防止本文件回潮）。
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

const CSS = readFileSync(resolve(process.cwd(), 'src/styles/components/editor.css'), 'utf-8');

/** 取 `.cm-git-blame-widget` 主规则的声明块（不含 `:hover` 变体）。 */
function blameRule(): string {
  const start = CSS.indexOf('.cm-editor .cm-git-blame-widget {');
  // 规则缺失时后续断言会以「空串不含 X」失败，错误信息不如显式抛出来得直接。
  if (start < 0) throw new Error('缺少 .cm-editor .cm-git-blame-widget 主规则');
  return CSS.slice(start, CSS.indexOf('}', start));
}

describe('git blame widget 样式', () => {
  it('should_keep_the_annotation_on_one_line', () => {
    const rule = blameRule();
    expect(rule).toContain('white-space: nowrap');
    expect(rule).toContain('overflow: hidden');
    expect(rule).toContain('text-overflow: ellipsis');
  });

  it('should_use_role_tokens_instead_of_raw_font_and_colors', () => {
    const rule = blameRule();
    expect(rule).toContain('font-family: var(--font-ui)');
    expect(rule).toContain('color: var(--text-muted)');
    // 裸色值（#rrggbb / rgb() / hsl() / oklch(）不得出现在本规则里。
    expect(rule).not.toMatch(/#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(|oklch\(/);
  });

  it('should_not_grow_the_line_box', () => {
    // 行内装饰不得改行高：作者信息比正文行高更大会让整段代码的行距抖动。
    expect(blameRule()).toContain('line-height: 1');
  });
});
