import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { updaterApi } from '../../api/updaterApi';
import {
  AUTO_CHECK_INTERVAL_MS,
  AUTO_CHECK_STARTUP_DELAY_MS,
  useAutoUpdateCheck,
} from '../useAutoUpdateCheck';

vi.mock('../../api/updaterApi', () => ({
  updaterApi: {
    getStatus: vi.fn(),
    check: vi.fn(),
    download: vi.fn(),
    installAndRestart: vi.fn(),
  },
}));

const mockCheck = vi.mocked(updaterApi.check);

describe('useAutoUpdateCheck', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    mockCheck.mockReset();
    mockCheck.mockResolvedValue({ kind: 'idle' });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('does nothing when disabled', () => {
    renderHook(() => useAutoUpdateCheck(false));
    act(() => {
      vi.advanceTimersByTime(AUTO_CHECK_STARTUP_DELAY_MS + AUTO_CHECK_INTERVAL_MS);
    });
    expect(mockCheck).not.toHaveBeenCalled();
  });

  it('checks once after the startup delay', () => {
    renderHook(() => useAutoUpdateCheck(true));
    act(() => {
      vi.advanceTimersByTime(AUTO_CHECK_STARTUP_DELAY_MS - 1);
    });
    expect(mockCheck).not.toHaveBeenCalled();
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(mockCheck).toHaveBeenCalledTimes(1);
  });

  it('repeats on the configured interval', () => {
    renderHook(() => useAutoUpdateCheck(true));
    act(() => {
      vi.advanceTimersByTime(AUTO_CHECK_STARTUP_DELAY_MS + AUTO_CHECK_INTERVAL_MS * 2);
    });
    expect(mockCheck).toHaveBeenCalledTimes(3);
  });

  it('swallows automatic-check failures', async () => {
    mockCheck.mockRejectedValue(new Error('offline'));
    renderHook(() => useAutoUpdateCheck(true));
    await act(async () => {
      vi.advanceTimersByTime(AUTO_CHECK_STARTUP_DELAY_MS);
      await Promise.resolve();
    });
    expect(mockCheck).toHaveBeenCalledTimes(1);
  });

  it('clears timers on unmount', () => {
    const { unmount } = renderHook(() => useAutoUpdateCheck(true));
    unmount();
    act(() => {
      vi.advanceTimersByTime(AUTO_CHECK_STARTUP_DELAY_MS + AUTO_CHECK_INTERVAL_MS);
    });
    expect(mockCheck).not.toHaveBeenCalled();
  });
});
