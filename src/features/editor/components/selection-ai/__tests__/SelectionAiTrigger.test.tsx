// @vitest-environment jsdom
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import SelectionAiTrigger, { platformShortcutLabel } from '../SelectionAiTrigger';

function setup(overrides: Partial<React.ComponentProps<typeof SelectionAiTrigger>> = {}) {
  const props: React.ComponentProps<typeof SelectionAiTrigger> = {
    onAsk: vi.fn(),
    onCopySelection: vi.fn(),
    onClose: vi.fn(),
    ...overrides,
  };
  render(<SelectionAiTrigger {...props} />);
  return props;
}

describe('platformShortcutLabel', () => {
  it('macOS 显示 ⌘K', () => {
    expect(platformShortcutLabel('MacIntel')).toBe('⌘K');
  });

  it('非 macOS 显示 Ctrl K', () => {
    expect(platformShortcutLabel('Win32')).toBe('Ctrl K');
    expect(platformShortcutLabel('Linux x86_64')).toBe('Ctrl K');
  });
});

describe('SelectionAiTrigger — 紧凑胶囊', () => {
  it('渲染 Ask AI、复制、关闭三个入口与快捷键提示', () => {
    setup();

    expect(screen.getByRole('button', { name: /Ask AI/ })).toBeInTheDocument();
    expect(screen.getByText(/⌘K|Ctrl K/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Copy' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Close' })).toBeInTheDocument();
  });

  it('点击 Ask AI → 展开面板', () => {
    const props = setup();

    fireEvent.click(screen.getByRole('button', { name: /Ask AI/ }));

    expect(props.onAsk).toHaveBeenCalledTimes(1);
  });

  it('复制按钮沿用瞬时 ✓ 反馈（不触发 AI 派发）', () => {
    const props = setup();

    fireEvent.click(screen.getByRole('button', { name: 'Copy' }));

    expect(props.onCopySelection).toHaveBeenCalledTimes(1);
    expect(props.onAsk).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Copied' })).toBeInTheDocument();
  });

  it('关闭按钮 → 关闭工具栏', () => {
    const props = setup();

    fireEvent.click(screen.getByRole('button', { name: 'Close' }));

    expect(props.onClose).toHaveBeenCalledTimes(1);
  });
});
