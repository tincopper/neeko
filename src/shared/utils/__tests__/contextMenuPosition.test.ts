import { describe, expect, it } from 'vitest';

import { computeContextMenuPosition } from '../contextMenuPosition';

const VIEWPORT = { width: 1200, height: 800 };

describe('computeContextMenuPosition', () => {
  it('anchors at the pointer when the menu fits', () => {
    expect(
      computeContextMenuPosition({
        anchor: { x: 100, y: 120 },
        size: { width: 220, height: 300 },
        itemCount: 10,
        viewport: VIEWPORT,
      }),
    ).toEqual({ left: 100, top: 120 });
  });

  it('clamps the left edge to the viewport margin when overflowing right', () => {
    expect(
      computeContextMenuPosition({
        anchor: { x: 1100, y: 120 },
        size: { width: 220, height: 300 },
        itemCount: 10,
        viewport: VIEWPORT,
      }),
    ).toEqual({ left: 1200 - 220 - 4, top: 120 });
  });

  it('clamps to the bottom margin on overflow, keeping the pointer inside the menu', () => {
    const pos = computeContextMenuPosition({
      anchor: { x: 100, y: 700 },
      size: { width: 220, height: 300 },
      itemCount: 10,
      viewport: VIEWPORT,
    });
    // 底部溢出只上移溢出量：top = 800 - 300 - 4 = 496（不翻到光标上方）
    expect(pos).toEqual({ left: 100, top: 800 - 300 - 4 });
    expect(pos.top).toBeLessThanOrEqual(700);
    expect(pos.top + 300).toBeGreaterThanOrEqual(700);
  });

  it('clamps to the bottom margin when the menu nearly fills the viewport height', () => {
    expect(
      computeContextMenuPosition({
        anchor: { x: 100, y: 300 },
        size: { width: 220, height: 700 },
        itemCount: 10,
        viewport: VIEWPORT,
      }),
    ).toEqual({ left: 100, top: 800 - 700 - 4 });
  });

  it('keeps the menu visible from the top margin when taller than the viewport', () => {
    expect(
      computeContextMenuPosition({
        anchor: { x: 100, y: 600 },
        size: { width: 220, height: 1200 },
        itemCount: 40,
        viewport: VIEWPORT,
      }),
    ).toEqual({ left: 100, top: 4 });
  });

  it('falls back to an estimate before the menu has been measured (jsdom)', () => {
    const pos = computeContextMenuPosition({
      anchor: { x: 100, y: 700 },
      size: { width: 0, height: 0 },
      itemCount: 9,
      viewport: { width: 1200, height: 800 },
    });
    expect(pos.left).toBe(100);
    // 9 * 28 = 252 ⇒ 700 + 252 > 796 ⇒ 夹紧到底边 800 - 252 - 4 = 544（不翻到光标上方）
    expect(pos.top).toBe(800 - 252 - 4);
    expect(pos.top).toBeLessThanOrEqual(700);
    expect(pos.top + 252).toBeGreaterThanOrEqual(700);
  });

  it('never returns negative coordinates', () => {
    expect(
      computeContextMenuPosition({
        anchor: { x: -50, y: -20 },
        size: { width: 220, height: 300 },
        itemCount: 10,
        viewport: VIEWPORT,
      }),
    ).toEqual({ left: 4, top: 4 });
  });
});
