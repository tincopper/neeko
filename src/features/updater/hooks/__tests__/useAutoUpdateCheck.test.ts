import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { updaterApi } from '../../api/updaterApi';
import {
  AUTO_CHECK_FOCUS_MIN_GAP_MS,
  AUTO_CHECK_INTERVAL_MS,
  AUTO_CHECK_RETRY_DELAYS_MS,
  AUTO_CHECK_STARTUP_DELAY_MS,
  useAutoUpdateCheck,
} from '../useAutoUpdateCheck';

vi.mock('../../api/updaterApi', () => ({
  updaterApi: {
    getStatus: vi.fn(),
    check: vi.fn(),
    checkBackground: vi.fn(),
    download: vi.fn(),
    installAndRestart: vi.fn(),
    changelog: vi.fn(),
  },
}));

/** 聚焦回调的注册点：由被测 hook 在 `__TAURI_INTERNALS__` 存在时订阅。 */
const focusHandlers: Array<(event: { payload: boolean }) => void> = [];

vi.mock('@tauri-apps/api/window', () => ({
  getCurrentWindow: () => ({
    onFocusChanged: (handler: (event: { payload: boolean }) => void) => {
      focusHandlers.push(handler);
      return Promise.resolve(() => {
        const index = focusHandlers.indexOf(handler);
        if (index >= 0) focusHandlers.splice(index, 1);
      });
    },
  }),
}));

const mockCheck = vi.mocked(updaterApi.checkBackground);

/** 推进假时钟并让已排队的微任务（`check()` 的 promise 链）跑完。 */
async function advance(ms: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

/** 模拟一次「窗口重新获得焦点」。 */
async function focus(): Promise<void> {
  await act(async () => {
    for (const handler of [...focusHandlers]) handler({ payload: true });
    await Promise.resolve();
  });
}

function enableTauriInternals(): void {
  (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {};
}

function clearTauriInternals(): void {
  delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
}

describe('useAutoUpdateCheck', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    focusHandlers.length = 0;
    mockCheck.mockReset();
    mockCheck.mockResolvedValue({ kind: 'idle' });
  });

  afterEach(() => {
    vi.useRealTimers();
    clearTauriInternals();
  });

  it('does nothing when disabled', async () => {
    renderHook(() => useAutoUpdateCheck(false));
    await advance(AUTO_CHECK_STARTUP_DELAY_MS + AUTO_CHECK_INTERVAL_MS);
    expect(mockCheck).not.toHaveBeenCalled();
  });

  it('checks once after the startup delay', async () => {
    renderHook(() => useAutoUpdateCheck(true));
    await advance(AUTO_CHECK_STARTUP_DELAY_MS - 1);
    expect(mockCheck).not.toHaveBeenCalled();
    await advance(1);
    expect(mockCheck).toHaveBeenCalledTimes(1);
  });

  it('repeats on the configured interval', async () => {
    renderHook(() => useAutoUpdateCheck(true));
    await advance(AUTO_CHECK_STARTUP_DELAY_MS);
    expect(mockCheck).toHaveBeenCalledTimes(1);
    await advance(AUTO_CHECK_INTERVAL_MS);
    expect(mockCheck).toHaveBeenCalledTimes(2);
    await advance(AUTO_CHECK_INTERVAL_MS);
    expect(mockCheck).toHaveBeenCalledTimes(3);
  });

  it('swallows automatic-check failures', async () => {
    mockCheck.mockRejectedValue(new Error('offline'));
    renderHook(() => useAutoUpdateCheck(true));
    await advance(AUTO_CHECK_STARTUP_DELAY_MS);
    expect(mockCheck).toHaveBeenCalledTimes(1);
  });

  it('backs off when the background check returns a retryable failure', async () => {
    mockCheck
      .mockResolvedValueOnce({ kind: 'failed', message: 'offline', retryable: true })
      .mockResolvedValue({ kind: 'idle' });
    renderHook(() => useAutoUpdateCheck(true));
    await advance(AUTO_CHECK_STARTUP_DELAY_MS);
    expect(mockCheck).toHaveBeenCalledTimes(1);

    await advance(AUTO_CHECK_RETRY_DELAYS_MS[0] - 1);
    expect(mockCheck).toHaveBeenCalledTimes(1);
    await advance(1);
    expect(mockCheck).toHaveBeenCalledTimes(2);
  });

  it('does not back off on a non-retryable failure', async () => {
    mockCheck
      .mockResolvedValueOnce({ kind: 'failed', message: 'bad signature', retryable: false })
      .mockResolvedValue({ kind: 'idle' });
    renderHook(() => useAutoUpdateCheck(true));
    await advance(AUTO_CHECK_STARTUP_DELAY_MS);
    expect(mockCheck).toHaveBeenCalledTimes(1);

    await advance(AUTO_CHECK_RETRY_DELAYS_MS[0] - 1);
    expect(mockCheck).toHaveBeenCalledTimes(1);
    await advance(1);
    expect(mockCheck).toHaveBeenCalledTimes(1);
    await advance(AUTO_CHECK_INTERVAL_MS - AUTO_CHECK_RETRY_DELAYS_MS[0]);
    expect(mockCheck).toHaveBeenCalledTimes(2);
  });

  it('retries a failed check after the first backoff instead of the full interval', async () => {
    mockCheck.mockRejectedValueOnce(new Error('offline')).mockResolvedValue({ kind: 'idle' });
    renderHook(() => useAutoUpdateCheck(true));
    await advance(AUTO_CHECK_STARTUP_DELAY_MS);
    expect(mockCheck).toHaveBeenCalledTimes(1);

    await advance(AUTO_CHECK_RETRY_DELAYS_MS[0] - 1);
    expect(mockCheck).toHaveBeenCalledTimes(1);
    await advance(1);
    expect(mockCheck).toHaveBeenCalledTimes(2);
  });

  it('backs off further while failures continue', async () => {
    mockCheck.mockRejectedValue(new Error('offline'));
    renderHook(() => useAutoUpdateCheck(true));
    await advance(AUTO_CHECK_STARTUP_DELAY_MS);

    await advance(AUTO_CHECK_RETRY_DELAYS_MS[0]);
    expect(mockCheck).toHaveBeenCalledTimes(2);

    // 第二次失败后退避到第二档（不是第一档）。
    await advance(AUTO_CHECK_RETRY_DELAYS_MS[1] - 1);
    expect(mockCheck).toHaveBeenCalledTimes(2);
    await advance(1);
    expect(mockCheck).toHaveBeenCalledTimes(3);
  });

  it('returns to the regular interval after a successful retry', async () => {
    mockCheck.mockRejectedValueOnce(new Error('offline')).mockResolvedValue({ kind: 'idle' });
    renderHook(() => useAutoUpdateCheck(true));
    await advance(AUTO_CHECK_STARTUP_DELAY_MS);
    await advance(AUTO_CHECK_RETRY_DELAYS_MS[0]);
    expect(mockCheck).toHaveBeenCalledTimes(2);

    await advance(AUTO_CHECK_INTERVAL_MS);
    expect(mockCheck).toHaveBeenCalledTimes(3);
  });

  it('checks when the window regains focus after the debounce gap', async () => {
    enableTauriInternals();
    renderHook(() => useAutoUpdateCheck(true));
    await advance(AUTO_CHECK_STARTUP_DELAY_MS);
    expect(mockCheck).toHaveBeenCalledTimes(1);

    await advance(AUTO_CHECK_FOCUS_MIN_GAP_MS);
    await focus();
    expect(mockCheck).toHaveBeenCalledTimes(2);
  });

  it('ignores focus within the debounce gap', async () => {
    enableTauriInternals();
    renderHook(() => useAutoUpdateCheck(true));
    await advance(AUTO_CHECK_STARTUP_DELAY_MS);

    await advance(AUTO_CHECK_FOCUS_MIN_GAP_MS - 1);
    await focus();
    expect(mockCheck).toHaveBeenCalledTimes(1);
  });

  it('does not bypass the startup delay on the launch focus event', async () => {
    enableTauriInternals();
    renderHook(() => useAutoUpdateCheck(true));
    await focus();
    expect(mockCheck).not.toHaveBeenCalled();
  });

  it('clears timers on unmount', async () => {
    const { unmount } = renderHook(() => useAutoUpdateCheck(true));
    unmount();
    await advance(AUTO_CHECK_STARTUP_DELAY_MS + AUTO_CHECK_INTERVAL_MS);
    expect(mockCheck).not.toHaveBeenCalled();
  });
});
