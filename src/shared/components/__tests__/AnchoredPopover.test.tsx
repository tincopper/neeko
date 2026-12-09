import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { AnchoredPopover } from '../AnchoredPopover';

function setViewport(width: number, height: number): void {
  Object.defineProperty(window, 'innerWidth', { value: width, configurable: true });
  Object.defineProperty(window, 'innerHeight', { value: height, configurable: true });
}

function anchorAt(top: number): HTMLElement {
  const el = document.createElement('button');
  el.getBoundingClientRect = () =>
    ({
      left: 100,
      top,
      right: 200,
      bottom: top + 16,
      width: 100,
      height: 16,
      x: 100,
      y: top,
      toJSON: () => ({}),
    }) as DOMRect;
  return el;
}

describe('AnchoredPopover', () => {
  afterEach(() => {
    setViewport(1024, 768);
  });

  it('renders nothing while closed', () => {
    const anchor = { current: anchorAt(100) };
    render(
      <AnchoredPopover anchorRef={anchor} open={false} onClose={vi.fn()} closeLabel="Close panel">
        <div>panel body</div>
      </AnchoredPopover>,
    );
    expect(screen.queryByText('panel body')).not.toBeInTheDocument();
  });

  it('portals the panel to body and closes from the backdrop', () => {
    const onClose = vi.fn();
    const anchor = { current: anchorAt(100) };
    render(
      <AnchoredPopover anchorRef={anchor} open onClose={onClose} closeLabel="Close panel">
        <div>panel body</div>
      </AnchoredPopover>,
    );

    expect(document.body).toContainElement(screen.getByText('panel body'));
    fireEvent.click(screen.getByLabelText('Close panel'));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('anchors below when the panel fits and caps its height to the free space', () => {
    setViewport(1024, 400);
    const anchor = { current: anchorAt(100) };
    render(
      <AnchoredPopover anchorRef={anchor} open onClose={vi.fn()} closeLabel="Close panel">
        <div>panel body</div>
      </AnchoredPopover>,
    );

    const wrapper = screen.getByTestId('anchored-popover');
    // 下方可用：400 - 116 - 4 - 8 = 272
    expect(wrapper).toHaveStyle({ top: `${116 + 4}px`, maxHeight: '272px' });
  });

  it('observes the anchor container so layout-driven moves re-measure', () => {
    const observed: Element[] = [];
    const original = globalThis.ResizeObserver;
    class RecordingObserver {
      observe(target: Element) {
        observed.push(target);
      }
      disconnect() {}
    }
    globalThis.ResizeObserver = RecordingObserver as unknown as typeof ResizeObserver;

    try {
      const anchorEl = anchorAt(100);
      const container = document.createElement('div');
      container.appendChild(anchorEl);
      document.body.appendChild(container);

      render(
        <AnchoredPopover
          anchorRef={{ current: anchorEl }}
          open
          onClose={vi.fn()}
          closeLabel="Close panel"
        >
          <div>panel body</div>
        </AnchoredPopover>,
      );

      // 观察的是**锚点的父容器**：锚点自身尺寸往往不变，只有容器会变；
      // 观察面板会自激（面板的限高反过来改变它自己的尺寸）。
      expect(observed).toEqual([container]);
      container.remove();
    } finally {
      globalThis.ResizeObserver = original;
    }
  });

  it('flips above when the trigger sits at the bottom edge', () => {
    setViewport(1024, 800);
    const anchor = { current: anchorAt(780) };
    render(
      <AnchoredPopover anchorRef={anchor} open onClose={vi.fn()} closeLabel="Close panel">
        <div>panel body</div>
      </AnchoredPopover>,
    );

    // 翻到上方时锚的是底边（`top` 不设），而不是只把动画原点翻过来。
    expect(screen.getByTestId('anchored-popover')).toHaveStyle({
      bottom: `${800 - 780 + 4}px`,
    });
  });
});
