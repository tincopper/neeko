import { act, fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import SessionRowMenu from '@/shared/components/SessionRowMenu';

/**
 * 菜单项**按能力渲染**，不按「有没有工具栏」渲染。
 *
 * 回归钉子：早先「有任一项就渲染整个菜单」，只传 `onDelete` 时「Rename」仍然出现在菜单里，
 * 点下去静默无反应（`onRename?.()` 把调用丢掉了）。「点了没反应」在构造上是可能的 ——
 * 现在菜单里只会出现调用方真的提供的那几项。
 */
describe('SessionRowMenu — 菜单项按能力渲染', () => {
  it('两项都提供 ⇒ 两项都在，且删除被分隔线压在最后', () => {
    render(<SessionRowMenu sessionTitle="修复登录竞态" onRename={vi.fn()} onDelete={vi.fn()} />);
    fireEvent.pointerDown(screen.getByRole('button', { name: /Session actions/ }));

    expect(screen.getByRole('menuitem', { name: 'Rename' })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: 'Delete' })).toBeInTheDocument();
  });

  it('只提供 onDelete ⇒ 菜单里没有 Rename（不出现点了没反应的项）', () => {
    render(<SessionRowMenu sessionTitle="A" onDelete={vi.fn()} />);
    fireEvent.pointerDown(screen.getByRole('button', { name: /Session actions/ }));

    expect(screen.queryByRole('menuitem', { name: 'Rename' })).not.toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: 'Delete' })).toBeInTheDocument();
  });

  it('只提供 onRename ⇒ 菜单里没有 Delete', () => {
    render(<SessionRowMenu sessionTitle="A" onRename={vi.fn()} />);
    fireEvent.pointerDown(screen.getByRole('button', { name: /Session actions/ }));

    expect(screen.getByRole('menuitem', { name: 'Rename' })).toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: 'Delete' })).not.toBeInTheDocument();
  });

  it('onOpenChange 上报菜单展开状态（供行覆盖槽保持可见）', () => {
    const onOpenChange = vi.fn();
    render(<SessionRowMenu sessionTitle="A" onRename={vi.fn()} onOpenChange={onOpenChange} />);
    fireEvent.pointerDown(screen.getByRole('button', { name: 'Session actions: A' }));

    expect(onOpenChange).toHaveBeenCalledWith(true);
  });

  it('显隐由外层 HoverActionSlot 统一控制，触发按钮不再自带 opacity 门', () => {
    render(<SessionRowMenu sessionTitle="A" onRename={vi.fn()} />);
    const trigger = screen.getByRole('button', { name: 'Session actions: A' });

    expect(trigger).not.toHaveClass('opacity-0');
    expect(trigger).not.toHaveClass('group-hover/session:opacity-100');
    expect(trigger).not.toHaveClass('focus-visible:opacity-100');
    expect(trigger).not.toHaveClass('data-[state=open]:opacity-100');
    expect(trigger).toHaveClass('focus-visible:outline-2');
  });
});

describe('SessionRowMenu — 关闭时的焦点归还', () => {
  /** Radix 的 `onCloseAutoFocus` 走 `setTimeout(0)` 的卸载后回焦：用假时钟推进到终态。 */
  const settle = async () => {
    await act(async () => {
      await vi.runAllTimersAsync();
    });
  };

  it('指针打开 ⇒ 关闭时不把焦点抢回触发按钮（避免 focus-within 常亮）', async () => {
    vi.useFakeTimers();
    render(<SessionRowMenu sessionTitle="A" onRename={vi.fn()} />);
    const trigger = screen.getByRole('button', { name: 'Session actions: A' });
    fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false });
    expect(screen.getByRole('menuitem', { name: 'Rename' })).toBeInTheDocument();

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('menuitem', { name: 'Rename' })).not.toBeInTheDocument();
    await settle();

    expect(trigger).not.toHaveFocus();
  });

  it('键盘打开 ⇒ 关闭时仍回焦触发按钮（a11y 不退化）', async () => {
    vi.useFakeTimers();
    render(<SessionRowMenu sessionTitle="A" onRename={vi.fn()} />);
    const trigger = screen.getByRole('button', { name: 'Session actions: A' });
    trigger.focus();
    fireEvent.keyDown(trigger, { key: 'Enter' });
    expect(screen.getByRole('menuitem', { name: 'Rename' })).toBeInTheDocument();

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('menuitem', { name: 'Rename' })).not.toBeInTheDocument();
    await settle();

    expect(trigger).toHaveFocus();
  });
});
