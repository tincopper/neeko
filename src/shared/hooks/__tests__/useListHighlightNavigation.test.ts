import { act, renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { useListHighlightNavigation, type ListNavKeyEvent } from '../useListHighlightNavigation';

function key(k: string, shiftKey = false): ListNavKeyEvent {
  return { key: k, shiftKey, preventDefault: vi.fn() };
}

describe('useListHighlightNavigation', () => {
  it('↑↓ 在结果内移动高亮，到尾回绕', () => {
    const { result } = renderHook(() => useListHighlightNavigation(3));

    act(() => result.current.handleNavKeyDown(key('ArrowDown'), () => {}));
    expect(result.current.index).toBe(1);

    act(() => result.current.handleNavKeyDown(key('ArrowDown'), () => {}));
    act(() => result.current.handleNavKeyDown(key('ArrowDown'), () => {}));
    expect(result.current.index).toBe(0);

    act(() => result.current.handleNavKeyDown(key('ArrowUp'), () => {}));
    expect(result.current.index).toBe(2);
  });

  it('Enter 交 onConfirm 并透传事件（Shift 可由调用方读）', () => {
    const onConfirm = vi.fn();
    const { result } = renderHook(() => useListHighlightNavigation(2));

    const ev = key('Enter', true);
    act(() => result.current.handleNavKeyDown(ev, onConfirm));

    expect(onConfirm).toHaveBeenCalledWith(ev);
    expect(ev.preventDefault).toHaveBeenCalled();
  });

  it('空列表：↑↓ 不越界（保持 0），Enter 仍交 onConfirm 由调用方判空', () => {
    const onConfirm = vi.fn();
    const { result } = renderHook(() => useListHighlightNavigation(0));

    act(() => result.current.handleNavKeyDown(key('ArrowDown'), onConfirm));
    expect(result.current.index).toBe(0);

    act(() => result.current.handleNavKeyDown(key('Enter'), onConfirm));
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });

  it('selectIndex / reset 控制高亮', () => {
    const { result } = renderHook(() => useListHighlightNavigation(3));

    act(() => result.current.selectIndex(2));
    expect(result.current.index).toBe(2);

    act(() => result.current.reset());
    expect(result.current.index).toBe(0);
  });

  it('其他按键不拦截（Esc 等留给调用方）', () => {
    const onConfirm = vi.fn();
    const ev = key('Escape');
    const { result } = renderHook(() => useListHighlightNavigation(3));

    act(() => result.current.handleNavKeyDown(ev, onConfirm));

    expect(ev.preventDefault).not.toHaveBeenCalled();
    expect(onConfirm).not.toHaveBeenCalled();
  });
});
