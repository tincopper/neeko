// @vitest-environment jsdom
import { fireEvent, render, screen, act } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useNotificationStore } from '@/shared/store/notificationStore';
import { flushMicrotasks } from '@/testing/async';

import SelectionAiTrigger, { platformShortcutLabel } from '../SelectionAiTrigger';
import { SELECTION_TRANSLATE_LABEL } from '../SelectionTranslateButton';

function setup(overrides: Partial<React.ComponentProps<typeof SelectionAiTrigger>> = {}) {
  const props: React.ComponentProps<typeof SelectionAiTrigger> = {
    onAsk: vi.fn(),
    onCopySelection: vi.fn(),
    onClose: vi.fn(),
    onTranslateSelection: vi.fn(async () => ({ ok: true })),
    canTranslateSelection: false,
    ...overrides,
  };
  render(<SelectionAiTrigger {...props} />);
  return props;
}

beforeEach(() => {
  useNotificationStore.setState({ notifications: [], unreadCount: 0 });
});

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

describe('SelectionAiTrigger — 翻译入口', () => {
  it('canTranslateSelection=false 时不渲染翻译按钮', () => {
    setup({ canTranslateSelection: false });

    expect(
      screen.queryByRole('button', { name: SELECTION_TRANSLATE_LABEL }),
    ).not.toBeInTheDocument();
  });

  it('canTranslateSelection=true 时渲染并点击调用 onTranslateSelection', () => {
    const props = setup({ canTranslateSelection: true });

    fireEvent.click(screen.getByRole('button', { name: SELECTION_TRANSLATE_LABEL }));

    expect(props.onTranslateSelection).toHaveBeenCalledTimes(1);
    expect(props.onAsk).not.toHaveBeenCalled();
  });

  it('翻译失败时经通知中心提示错误', async () => {
    setup({
      canTranslateSelection: true,
      onTranslateSelection: vi.fn(async () => ({ ok: false, error: '当前文件不支持注释翻译' })),
    });

    fireEvent.click(screen.getByRole('button', { name: SELECTION_TRANSLATE_LABEL }));

    await act(async () => {
      await flushMicrotasks();
    });
    const notifications = useNotificationStore.getState().notifications;
    expect(notifications).toHaveLength(1);
    expect(notifications[0]).toMatchObject({ type: 'error', message: '当前文件不支持注释翻译' });
  });
});
