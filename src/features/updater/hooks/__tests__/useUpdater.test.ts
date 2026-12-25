import { listen } from '@tauri-apps/api/event';
import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { flushMicrotasks } from '@/testing/async';

import { updaterApi } from '../../api/updaterApi';
import { useUpdaterStore } from '../../store/updaterStore';
import type { ReleaseInfo, UpdateStatus } from '../../types';
import { useUpdater } from '../useUpdater';
import { useUpdaterBridge } from '../useUpdaterBridge';

vi.mock('../../api/updaterApi', () => ({
  updaterApi: {
    getStatus: vi.fn(),
    check: vi.fn(),
    download: vi.fn(),
    installAndRestart: vi.fn(),
  },
}));

const mockGetStatus = vi.mocked(updaterApi.getStatus);
const mockCheck = vi.mocked(updaterApi.check);
const mockListen = vi.mocked(listen);

const release: ReleaseInfo = {
  version: '1.0.13',
  currentVersion: '1.0.12',
  notes: null,
  pubDateUnix: null,
  releaseUrl: 'https://github.com/tincopper/neeko/releases/tag/v1.0.13',
};

const available: UpdateStatus = { kind: 'available', release, installMode: 'inPlace' };

let emitted: ((event: { payload: UpdateStatus }) => void) | undefined;
let unsubscribe: ReturnType<typeof vi.fn>;

beforeEach(() => {
  mockGetStatus.mockReset();
  mockCheck.mockReset();
  emitted = undefined;
  mockListen.mockReset();
  unsubscribe = vi.fn();
  mockListen.mockImplementation(((_event: string, handler: never) => {
    emitted = handler as unknown as (event: { payload: UpdateStatus }) => void;
    return Promise.resolve(unsubscribe);
  }) as never);
  useUpdaterStore.setState({ status: { kind: 'idle' }, skippedVersion: null });
});

describe('useUpdaterBridge', () => {
  it('reads the initial snapshot on mount', async () => {
    mockGetStatus.mockResolvedValue(available);
    renderHook(() => useUpdaterBridge());
    await act(async () => {
      await flushMicrotasks();
    });
    expect(useUpdaterStore.getState().status).toEqual(available);
  });

  it('replaces the snapshot when an event arrives', async () => {
    mockGetStatus.mockResolvedValue({ kind: 'idle' });
    renderHook(() => useUpdaterBridge());
    await act(async () => {
      await flushMicrotasks();
    });
    expect(mockGetStatus).toHaveBeenCalled();

    act(() => {
      emitted?.({ payload: { kind: 'ready', release } });
    });
    expect(useUpdaterStore.getState().status).toEqual({ kind: 'ready', release });
  });

  it('unsubscribes on unmount', async () => {
    mockGetStatus.mockResolvedValue({ kind: 'idle' });
    const { unmount } = renderHook(() => useUpdaterBridge());
    await act(async () => {
      await flushMicrotasks();
    });
    expect(mockGetStatus).toHaveBeenCalled();
    unmount();
    await act(async () => {
      await flushMicrotasks();
    });
    expect(unsubscribe).toHaveBeenCalled();
  });
});

describe('useUpdater', () => {
  it('derives visibility from status and skipped version', () => {
    useUpdaterStore.setState({ status: available, skippedVersion: null });
    const { result } = renderHook(() => useUpdater());
    expect(result.current.visible).toBe(true);

    act(() => {
      result.current.skipVersion('1.0.13');
    });
    expect(result.current.visible).toBe(false);
    expect(useUpdaterStore.getState().skippedVersion).toBe('1.0.13');
  });

  it('persists the skipped version in localStorage', () => {
    const { result } = renderHook(() => useUpdater());
    act(() => {
      result.current.skipVersion('1.0.13');
    });
    expect(window.localStorage.getItem('neeko.updater.skippedVersion')).toBe('1.0.13');

    act(() => {
      result.current.unskipVersion();
    });
    expect(window.localStorage.getItem('neeko.updater.skippedVersion')).toBeNull();
  });

  it('records a rejected command without faking backend status', async () => {
    useUpdaterStore.setState({ status: available, skippedVersion: null });
    mockCheck.mockRejectedValue({ message: 'invalid updater transition' });
    const { result } = renderHook(() => useUpdater());

    await act(async () => {
      await result.current.check();
    });

    expect(result.current.actionError).toContain('invalid updater transition');
    // 后端仍是权威：前端不得把状态改写成 Failed
    expect(useUpdaterStore.getState().status).toEqual(available);
  });

  it('clears a previous action error before retrying', async () => {
    mockCheck.mockResolvedValue({ kind: 'checking' });
    const { result } = renderHook(() => useUpdater());

    await act(async () => {
      await result.current.check();
    });
    expect(result.current.actionError).toBeNull();
    expect(mockCheck).toHaveBeenCalledTimes(1);
  });

  it('exposes the download percentage', () => {
    useUpdaterStore.setState({
      status: { kind: 'downloading', release, downloaded: 25, total: 100 },
      skippedVersion: null,
    });
    const { result } = renderHook(() => useUpdater());
    expect(result.current.percent).toBe(25);
    expect(result.current.busy).toBe(true);
  });
});
