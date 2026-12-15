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

  it('flips above the pointer when overflowing bottom and space above fits', () => {
    expect(
      computeContextMenuPosition({
        anchor: { x: 100, y: 700 },
        size: { width: 220, height: 300 },
        itemCount: 10,
        viewport: VIEWPORT,
      }),
    ).toEqual({ left: 100, top: 400 });
  });

  it('clamps to the bottom margin when neither below nor above fits', () => {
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
    // 9 * 28 = 252 ⇒ 700 + 252 > 796 ⇒ 翻到光标上方 700 - 252 = 448
    expect(pos.top).toBe(448);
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
