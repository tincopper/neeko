import { afterEach, describe, expect, it } from 'vitest';

import { getFloatingPanelPosition } from '../popoverPosition';

/** 伪造视口尺寸（jsdom 默认 1024×768）。 */
function setViewport(width: number, height: number): void {
  Object.defineProperty(window, 'innerWidth', { value: width, configurable: true });
  Object.defineProperty(window, 'innerHeight', { value: height, configurable: true });
}

/** 伪造锚点几何（顶边 `top`，高 16px）。 */
function anchorAt(left: number, top: number, width = 100): HTMLElement {
  const el = document.createElement('button');
  el.getBoundingClientRect = () =>
    ({
      left,
      top,
      right: left + width,
      bottom: top + 16,
      width,
      height: 16,
      x: left,
      y: top,
      toJSON: () => ({}),
    }) as DOMRect;
  return el;
}

describe('getFloatingPanelPosition', () => {
  afterEach(() => {
    setViewport(1024, 768);
  });

  it('prefers the space below when the panel fits', () => {
    setViewport(1024, 800);
    const pos = getFloatingPanelPosition(anchorAt(100, 100), { width: 300, height: 200 });
    expect(pos.side).toBe('below');
    expect(pos.top).toBe(100 + 16 + 4);
    expect(pos.bottom).toBeUndefined();
  });

  it('flips above when the panel does not fit below', () => {
    setViewport(1024, 800);
    // 锚点在 780：下方只剩 800-796-4-8 < 0
    const pos = getFloatingPanelPosition(anchorAt(100, 780), { width: 300, height: 200 });
    expect(pos.side).toBe('above');
    expect(pos.bottom).toBe(800 - 780 + 4);
    expect(pos.top).toBeUndefined();
  });

  it('stays below when the anchor sits at the top and the panel fits', () => {
    setViewport(1024, 800);
    const pos = getFloatingPanelPosition(anchorAt(100, 4), { width: 300, height: 700 });
    expect(pos.side).toBe('below');
  });

  it('caps the height to the chosen side when neither side fits', () => {
    setViewport(1024, 400);
    // 两侧都不够：下方 400-216-4-8=172，上方 200-4-8=188 ⇒ 选上方，限高 188
    const pos = getFloatingPanelPosition(anchorAt(100, 200), { width: 300, height: 500 });
    expect(pos.side).toBe('above');
    expect(pos.maxHeight).toBe(188);
  });

  it('never exceeds the caller height cap', () => {
    setViewport(1024, 800);
    const pos = getFloatingPanelPosition(anchorAt(100, 100), {
      width: 300,
      height: 200,
      maxHeight: 120,
    });
    expect(pos.maxHeight).toBe(120);
  });

  it('clamps the left edge to the padding', () => {
    setViewport(1024, 800);
    const pos = getFloatingPanelPosition(anchorAt(-40, 100), { width: 300, height: 100 });
    expect(pos.left).toBe(8);
  });

  it('shifts left when the panel would overflow the right edge', () => {
    setViewport(1024, 800);
    const pos = getFloatingPanelPosition(anchorAt(900, 100, 100), { width: 300, height: 100 });
    expect(pos.left).toBe(1024 - 300 - 8);
  });

  it('clamps to padding when the panel is wider than the viewport', () => {
    setViewport(320, 800);
    const pos = getFloatingPanelPosition(anchorAt(200, 100), { width: 400, height: 100 });
    expect(pos.left).toBe(8);
  });

  it('right-aligns the panel to the anchor right edge', () => {
    setViewport(1024, 800);
    const pos = getFloatingPanelPosition(anchorAt(800, 100, 100), {
      width: 200,
      height: 100,
      align: 'right',
    });
    // 锚点右缘 900 - 面板宽 200 = 700（左对齐会是 800）
    expect(pos.left).toBe(700);
  });

  it('clamps a right-aligned panel that would overflow the left edge', () => {
    setViewport(1024, 800);
    const pos = getFloatingPanelPosition(anchorAt(20, 100, 100), {
      width: 400,
      height: 100,
      align: 'right',
    });
    // 锚点右缘 120 - 400 = -280 ⇒ 夹到 padding
    expect(pos.left).toBe(8);
  });

  it('honours a custom gap', () => {
    setViewport(1024, 800);
    const pos = getFloatingPanelPosition(anchorAt(100, 100), {
      width: 300,
      height: 100,
      gap: 12,
    });
    expect(pos.top).toBe(100 + 16 + 12);
  });
});
