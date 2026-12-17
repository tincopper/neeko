// @vitest-environment node
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

const STYLES_DIR = resolve(__dirname, '..');
const ANIMATIONS_CSS = readFileSync(resolve(STYLES_DIR, 'motion/animations.css'), 'utf8');

function collectCss(dir: string): Array<{ file: string; text: string }> {
  const out: Array<{ file: string; text: string }> = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...collectCss(full));
    else if (entry.name.endsWith('.css'))
      out.push({ file: full, text: readFileSync(full, 'utf8') });
  }
  return out;
}

/**
 * 渲染性能契约（T7）：
 * - `live-dot-running` 呼吸环只用 transform/opacity 伪元素动画（不再动画 box-shadow，
 *   避免 running 会话点每帧触发主线程 Style/Paint）；
 * - 全仓样式禁止 `transition: all`（会连带过渡布局属性，hover 高频列表行放大开销）。
 */
describe('渲染性能契约（样式）', () => {
  it('live-dot 呼吸环使用 transform/opacity 合成属性，不再动画 box-shadow', () => {
    const block = /@keyframes live-dot-ring\s*\{([\s\S]*?)\n\s*\}/.exec(ANIMATIONS_CSS)?.[1] ?? '';
    expect(block).toContain('transform: scale');
    expect(block).toContain('opacity');
    expect(block).not.toContain('box-shadow');
    expect(ANIMATIONS_CSS).not.toContain('@keyframes live-dot-pulse');
    expect(ANIMATIONS_CSS).toContain('.live-dot-running::after');
  });

  it('全仓 CSS 禁止 transition: all', () => {
    const offenders = collectCss(STYLES_DIR)
      .filter(({ text }) => /transition:\s*all\b/.test(text))
      .map(({ file }) => file);
    expect(offenders).toEqual([]);
  });
});
