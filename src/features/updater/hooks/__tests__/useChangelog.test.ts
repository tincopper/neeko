import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { flushMicrotasks } from '@/testing/async';

import { updaterApi } from '../../api/updaterApi';
import type { Changelog } from '../../types';
import { useChangelog } from '../useChangelog';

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

const mockChangelog = vi.mocked(updaterApi.changelog);

const changelog: Changelog = {
  currentVersion: '1.0.10',
  latestVersion: '1.0.13',
  totalVersions: 2,
  source: 'releases',
  releases: [
    {
      version: '1.0.13',
      pubDateUnix: null,
      entries: [{ category: 'fix', text: 'crash on quit' }],
    },
  ],
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

beforeEach(() => {
  mockChangelog.mockReset();
});

describe('useChangelog', () => {
  it('stays idle and does not fetch while disabled', () => {
    const { result } = renderHook(() => useChangelog(false));
    expect(result.current.state).toEqual({ status: 'idle', changelog: null });
    expect(mockChangelog).not.toHaveBeenCalled();
  });

  it('loads the changelog when enabled', async () => {
    mockChangelog.mockResolvedValue(changelog);
    const { result } = renderHook(() => useChangelog(true));
    expect(result.current.state.status).toBe('loading');
    await act(async () => {
      await flushMicrotasks();
    });
    expect(result.current.state).toEqual({ status: 'ready', changelog });
    expect(mockChangelog).toHaveBeenCalledTimes(1);
  });

  it('surfaces the error message on failure', async () => {
    mockChangelog.mockRejectedValue({ message: 'rate limited' });
    const { result } = renderHook(() => useChangelog(true));
    await act(async () => {
      await flushMicrotasks();
    });
    expect(result.current.state).toEqual({
      status: 'error',
      changelog: null,
      message: 'rate limited',
    });
  });

  it('ignores an in-flight result after disabling', async () => {
    const pending = deferred<Changelog>();
    mockChangelog.mockReturnValue(pending.promise);
    const { result, rerender } = renderHook(({ enabled }) => useChangelog(enabled), {
      initialProps: { enabled: true },
    });
    expect(result.current.state.status).toBe('loading');

    rerender({ enabled: false });
    expect(result.current.state).toEqual({ status: 'idle', changelog: null });

    await act(async () => {
      pending.resolve(changelog);
      await Promise.resolve();
    });
    expect(result.current.state).toEqual({ status: 'idle', changelog: null });
  });

  it('ignores an in-flight result after unmount', async () => {
    const pending = deferred<Changelog>();
    mockChangelog.mockReturnValue(pending.promise);
    const { unmount } = renderHook(() => useChangelog(true));
    unmount();

    await act(async () => {
      pending.resolve(changelog);
      await Promise.resolve();
    });
    expect(mockChangelog).toHaveBeenCalledTimes(1);
  });

  it('refetches when re-enabled', async () => {
    mockChangelog.mockResolvedValue(changelog);
    const { result, rerender } = renderHook(({ enabled }) => useChangelog(enabled), {
      initialProps: { enabled: true },
    });
    await act(async () => {
      await flushMicrotasks();
    });
    expect(result.current.state.status).toBe('ready');

    rerender({ enabled: false });
    expect(result.current.state.status).toBe('idle');
    rerender({ enabled: true });
    await act(async () => {
      await flushMicrotasks();
    });
    expect(result.current.state.status).toBe('ready');
    expect(mockChangelog).toHaveBeenCalledTimes(2);
  });

  it('reloads on demand', async () => {
    mockChangelog
      .mockResolvedValueOnce(changelog)
      .mockResolvedValueOnce({ ...changelog, totalVersions: 5 });
    const { result } = renderHook(() => useChangelog(true));
    await act(async () => {
      await flushMicrotasks();
    });
    expect(result.current.state.status).toBe('ready');

    act(() => {
      result.current.reload();
    });
    await act(async () => {
      await flushMicrotasks();
    });
    expect(result.current.state.changelog?.totalVersions).toBe(5);
    expect(mockChangelog).toHaveBeenCalledTimes(2);
  });
});
