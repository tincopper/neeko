import { render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import ContextMenu from '../ContextMenu';

function mockMenuRect(width: number, height: number) {
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
    x: 0,
    y: 0,
    width,
    height,
    top: 0,
    left: 0,
    right: width,
    bottom: height,
    toJSON: () => ({}),
  } as DOMRect);
}

function showMenu(position: { x: number; y: number }) {
  render(
    <ContextMenu
      items={[
        { label: 'Copy', action: vi.fn() },
        { label: 'Paste', action: vi.fn() },
      ]}
      position={position}
      onClose={vi.fn()}
    />,
  );
  return screen.getByTestId('context-menu');
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('ContextMenu positioning', () => {
  it('anchors at the pointer when the measured menu fits', () => {
    mockMenuRect(220, 300);
    const menu = showMenu({ x: 100, y: 120 });

    expect(menu).toHaveStyle({ left: '100px', top: '120px', visibility: 'visible' });
  });

  it('clamps to the bottom margin when the measured menu overflows the bottom', () => {
    mockMenuRect(220, 300);
    const menu = showMenu({ x: 100, y: 700 });

    // 700 + 300 > 768 - 4 ⇒ 只上移溢出量夹紧到底边 768 - 300 - 4 = 464（指针 700 仍在菜单内，不翻到光标上方）
    expect(menu).toHaveStyle({ left: '100px', top: '464px' });
  });

  it('clamps to the right edge when the measured menu overflows horizontally', () => {
    mockMenuRect(220, 300);
    const menu = showMenu({ x: 950, y: 100 });

    expect(menu).toHaveStyle({ left: `${1024 - 220 - 4}px`, top: '100px' });
  });

  it('clamps to the top margin when the measured menu is taller than the viewport', () => {
    mockMenuRect(220, 900);
    const menu = showMenu({ x: 100, y: 500 });

    expect(menu).toHaveStyle({ left: '100px', top: '4px', maxHeight: 'calc(100vh - 8px)' });
  });
});
