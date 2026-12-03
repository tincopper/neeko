import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import TitleBar from '../TitleBar';

describe('TitleBar', () => {
  it('renders the left actions slot', () => {
    render(<TitleBar leftActions={<button type="button">update entry</button>} />);
    expect(screen.getByRole('button', { name: 'update entry' })).toBeInTheDocument();
  });

  it('does not mark left actions as a drag region', () => {
    render(<TitleBar leftActions={<button type="button">update entry</button>} />);
    const entry = screen.getByRole('button', { name: 'update entry' });
    // Tauri 的 `isDragRegion` 从事件目标向上走 composedPath：可点击元素（button）
    // 在没有属性时直接阻断拖拽；`true` 只对「直接点击该元素」生效。
    // 因此插槽按钮既不能自己带属性，也不应嵌进需要拖拽的图标容器。
    expect(entry).not.toHaveAttribute('data-tauri-drag-region');
    expect(entry.parentElement?.hasAttribute('data-tauri-drag-region')).toBe(false);
  });
});
