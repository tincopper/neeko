// @vitest-environment node
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

const EDITOR_CSS = readFileSync(resolve(__dirname, '../components/editor.css'), 'utf8');

/**
 * WebKit gutter 布局性能守卫（2026-12-16 实测）：
 *
 * CodeMirror base theme 给每个 `.cm-gutter` 列设 `min-height: 100%`，而列是
 * `.cm-gutters`（flex 行，`height: 100%` + 内联 `min-height = 内容高度 px`）的
 * flex item。WebKit 里这条百分比 min-height 会让每次内容重排对整列子树做多遍布局：
 * 75 行 Go 文件打一次字强制布局 13ms（隐藏 `.cm-gutters` 仅 2ms），中文打字 CPU ~70%。
 *
 * `editor.css` 用 `!important` 归零后布局 13ms → 2ms（CPU 峰值 ~20%）。CM 运行时注入的
 * base theme 不在 @layer 内，缺 `!important` 时层内声明赢不了它 —— 本守卫锁住两者。
 */
describe('编辑器 gutter 布局性能守卫（WKWebView）', () => {
  it('editor.css 必须把 .cm-gutter 的 min-height 归零（!important 覆盖 CM base theme）', () => {
    const rule = /\.cm-editor\s+\.cm-gutter\s*\{([^}]*)\}/.exec(EDITOR_CSS);
    expect(rule).not.toBeNull();
    expect(rule?.[1] ?? '').toMatch(/min-height:\s*0\s*!important/);
  });
});
