import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { MIN_VISIBLE_MS, useRefreshAction } from '../useRefreshAction';

describe('useRefreshAction', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('marks the action busy until the minimum visible duration has elapsed', async () => {
    let resolveRun!: () => void;
    const run = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveRun = resolve;
        }),
    );
    const { result } = renderHook(() => useRefreshAction(run));

    act(() => result.current.onRefresh());
    expect(result.current.busy).toBe(true);
    expect(run).toHaveBeenCalledOnce();

    await act(async () => {
      resolveRun();
      await Promise.resolve();
    });
    expect(result.current.busy).toBe(true);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(MIN_VISIBLE_MS);
    });
    expect(result.current.busy).toBe(false);
  });

  it('ignores a second refresh while the first one is in flight', async () => {
    let resolveRun!: () => void;
    const run = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveRun = resolve;
        }),
    );
    const { result } = renderHook(() => useRefreshAction(run));

    act(() => {
      result.current.onRefresh();
      result.current.onRefresh();
    });
    expect(run).toHaveBeenCalledOnce();

    await act(async () => {
      resolveRun();
      await vi.advanceTimersByTimeAsync(MIN_VISIBLE_MS);
    });
    expect(result.current.busy).toBe(false);
  });

  it('clears busy after a rejected refresh without leaking an unhandled rejection', async () => {
    const run = vi.fn().mockRejectedValue(new Error('refresh failed'));
    const { result } = renderHook(() => useRefreshAction(run));

    act(() => result.current.onRefresh());
    expect(result.current.busy).toBe(true);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(MIN_VISIBLE_MS);
    });

    expect(result.current.busy).toBe(false);
    expect(console.error).toHaveBeenCalledWith('[refresh] Refresh failed', expect.any(Error));
  });

  it('does not update state after unmount', async () => {
    let resolveRun!: () => void;
    const run = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveRun = resolve;
        }),
    );
    const { result, unmount } = renderHook(() => useRefreshAction(run));

    act(() => result.current.onRefresh());
    unmount();

    await act(async () => {
      resolveRun();
      await vi.advanceTimersByTimeAsync(MIN_VISIBLE_MS);
    });
    expect(run).toHaveBeenCalledOnce();
  });
});
