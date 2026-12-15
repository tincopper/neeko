/**
 * `stubLayout` 契约：jsdom 没有布局树，`clientHeight` / `scrollHeight` 恒 0，
 * 所有「有布局盒才记录 / 测量后才恢复」的用例必须显式造出布局盒。
 */
import { describe, expect, it } from 'vitest';

import { stubLayout } from '../layout';

function makeEl(): HTMLElement {
  const el = document.createElement('div');
  document.body.appendChild(el);
  return el;
}

describe('stubLayout', () => {
  it('jsdom 默认无布局盒（读值恒 0）', () => {
    const el = makeEl();
    expect(el.clientHeight).toBe(0);
    expect(el.scrollHeight).toBe(0);
    expect(el.scrollTop).toBe(0);
  });

  it('stubLayout 后读到注入的 clientHeight / scrollHeight', () => {
    const el = makeEl();
    stubLayout(el, { clientHeight: 200, scrollHeight: 2000 });
    expect(el.clientHeight).toBe(200);
    expect(el.scrollHeight).toBe(2000);
  });

  it('返回的 setter 能切换布局盒（隐藏 ↔ 可见）', () => {
    const el = makeEl();
    const setLayout = stubLayout(el, { clientHeight: 0, scrollHeight: 0 });

    setLayout({ clientHeight: 200, scrollHeight: 2000 });
    expect(el.clientHeight).toBe(200);
    expect(el.scrollHeight).toBe(2000);

    setLayout({ clientHeight: 0 });
    expect(el.clientHeight).toBe(0);
    // 未传入的字段保持原值，避免「只改一半」被意外清零。
    expect(el.scrollHeight).toBe(2000);
  });

  it('scrollTop 可写可读', () => {
    const el = makeEl();
    stubLayout(el, { clientHeight: 200, scrollHeight: 2000 });
    el.scrollTop = 600;
    expect(el.scrollTop).toBe(600);
  });

  it('restore 还原为 jsdom 原始（无布局盒）行为', () => {
    const el = makeEl();
    const setLayout = stubLayout(el, { clientHeight: 200, scrollHeight: 2000 });
    setLayout({ clientHeight: 100 });
    el.scrollTop = 123;

    setLayout.restore();

    expect(el.clientHeight).toBe(0);
    expect(el.scrollHeight).toBe(0);
    expect(el.scrollTop).toBe(0);
    // 还原后直接写 scrollTop 仍按原生行为生效，且不受 stub 的局部变量干扰。
    el.scrollTop = 42;
    expect(el.scrollTop).toBe(42);
  });
});
