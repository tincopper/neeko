// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  createTrailingDebounce,
  GIT_REFRESH_DEBOUNCE_MS,
  type TrailingDebounce,
} from '../trailingDebounce';

let debounce: TrailingDebounce | null = null;

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  debounce?.cancel();
  debounce = null;
  vi.useRealTimers();
});

describe('createTrailingDebounce', () => {
  it('窗口内多次 schedule 只在最后一次之后跑一次', () => {
    const run = vi.fn();
    debounce = createTrailingDebounce(GIT_REFRESH_DEBOUNCE_MS, run);

    debounce.schedule();
    vi.advanceTimersByTime(100);
    debounce.schedule();
    vi.advanceTimersByTime(100);
    debounce.schedule();
    expect(run).not.toHaveBeenCalled();

    vi.advanceTimersByTime(GIT_REFRESH_DEBOUNCE_MS - 1);
    expect(run).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('cancel 取消未触发的调用', () => {
    const run = vi.fn();
    debounce = createTrailingDebounce(GIT_REFRESH_DEBOUNCE_MS, run);

    debounce.schedule();
    expect(debounce.pending).toBe(true);
    debounce.cancel();
    expect(debounce.pending).toBe(false);
    vi.advanceTimersByTime(GIT_REFRESH_DEBOUNCE_MS * 2);
    expect(run).not.toHaveBeenCalled();
  });
});
