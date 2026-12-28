import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useWindowFocus } from '../useWindowFocus';

const { onFocusChangedMock, unlistenMock } = vi.hoisted(() => ({
  onFocusChangedMock: vi.fn(),
  unlistenMock: vi.fn(() => Promise.resolve()),
}));

vi.mock('@tauri-apps/api/window', () => ({
  getCurrentWindow: vi.fn(() => ({ onFocusChanged: onFocusChangedMock })),
}));

type FocusHandler = (event: { payload: boolean }) => void;

describe('useWindowFocus', () => {
  let handlers: FocusHandler[];

  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    unlistenMock.mockResolvedValue(undefined);
    handlers = [];
    onFocusChangedMock.mockImplementation((cb: FocusHandler) => {
      handlers.push(cb);
      return Promise.resolve(unlistenMock);
    });
    (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = { metadata: {} };
  });

  afterEach(() => {
    vi.useRealTimers();
    delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
  });

  const emitFocus = async (focused: boolean) => {
    await act(async () => {
      for (const cb of handlers) cb({ payload: focused });
    });
  };

  it('非 Tauri 环境（无 __TAURI_INTERNALS__）不订阅窗口事件', () => {
    delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
    renderHook(() => useWindowFocus(vi.fn()));
    expect(onFocusChangedMock).not.toHaveBeenCalled();
  });

  it('聚焦时触发回调，失焦不触发', async () => {
    const onFocus = vi.fn();
    renderHook(() => useWindowFocus(onFocus));

    await emitFocus(false);
    expect(onFocus).not.toHaveBeenCalled();

    await emitFocus(true);
    expect(onFocus).toHaveBeenCalledTimes(1);
  });

  it('debounceMs 尾部去抖：连续聚焦只执行最后一次', async () => {
    const onFocus = vi.fn();
    renderHook(() => useWindowFocus(onFocus, 200));

    await emitFocus(true);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(100);
    });
    await emitFocus(true);
    expect(onFocus).not.toHaveBeenCalled();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(199);
    });
    expect(onFocus).not.toHaveBeenCalled();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(onFocus).toHaveBeenCalledTimes(1);
  });

  it('回调引用更新不重新订阅且始终调用最新回调', async () => {
    const first = vi.fn();
    const second = vi.fn();
    const { rerender } = renderHook(({ cb }: { cb: () => void }) => useWindowFocus(cb), {
      initialProps: { cb: first },
    });
    await act(async () => {
      await Promise.resolve();
    });

    rerender({ cb: second });
    await emitFocus(true);

    expect(onFocusChangedMock).toHaveBeenCalledTimes(1);
    expect(unlistenMock).not.toHaveBeenCalled();
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);
  });

  it('卸载时取消未触发的去抖计时器并注销窗口监听', async () => {
    const onFocus = vi.fn();
    const { unmount } = renderHook(() => useWindowFocus(onFocus, 200));

    await emitFocus(true);
    unmount();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });
    expect(onFocus).not.toHaveBeenCalled();
    expect(unlistenMock).toHaveBeenCalledTimes(1);
  });
});
