import { act, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { CommitEntry, CommitLogPage } from '@/features/git/types';
import type { ProjectCommands } from '@/shared/types/activeProject';
import type { WorkspaceKey } from '@/shared/utils/workspaceRef';

import { useCommitLogQuery } from '../useCommitLogQuery';

function commit(hash: string): CommitEntry {
  return {
    hash,
    short_hash: hash.slice(0, 7),
    author: 'Alice',
    timestamp: '2026-12-15T00:00:00Z',
    message: `commit ${hash}`,
    refs: '',
    parents: [],
  };
}

function page(commits: CommitEntry[], total: number, has_more: boolean): CommitLogPage {
  return { commits, total, has_more };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const W1 = 'p1:main' as WorkspaceKey;
const W2 = 'p2:main' as WorkspaceKey;

function setup(queryCommitLog: ReturnType<typeof vi.fn>) {
  return { queryCommitLog } as unknown as ProjectCommands;
}

const baseProps = {
  commands: null as ProjectCommands | null,
  enabled: true,
  workspaceKey: W1 as WorkspaceKey | null,
  revision: null as string | null,
  search: '',
  author: null as string | null,
  since: null as string | null,
  until: null as string | null,
  path: null as string | null,
};

afterEach(() => {
  vi.useRealTimers();
});

describe('useCommitLogQuery', () => {
  it('debounces search input by 250ms and sends one query', async () => {
    vi.useFakeTimers();
    const queryCommitLog = vi.fn().mockResolvedValue(page([], 0, false));
    const commands = setup(queryCommitLog);
    const { rerender } = renderHook(
      ({ search }: { search: string }) => useCommitLogQuery({ ...baseProps, commands, search }),
      { initialProps: { search: '' } },
    );
    await act(async () => {});
    expect(queryCommitLog).toHaveBeenCalledTimes(1);
    queryCommitLog.mockClear();

    rerender({ search: 'fix' });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(100);
    });
    expect(queryCommitLog).not.toHaveBeenCalled();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(160);
    });
    expect(queryCommitLog).toHaveBeenCalledTimes(1);
    expect(queryCommitLog.mock.calls[0][0]).toMatchObject({ search: 'fix', skip: 0 });
  });

  it('discards stale responses when filters change mid-flight', async () => {
    const first = deferred<CommitLogPage>();
    const second = deferred<CommitLogPage>();
    const queryCommitLog = vi
      .fn()
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);
    const commands = setup(queryCommitLog);
    const { result, rerender } = renderHook(
      ({ author }: { author: string | null }) =>
        useCommitLogQuery({ ...baseProps, commands, author }),
      { initialProps: { author: null as string | null } },
    );
    await act(async () => {});
    expect(queryCommitLog).toHaveBeenCalledTimes(1);

    rerender({ author: 'Bob' });
    await act(async () => {});
    expect(queryCommitLog).toHaveBeenCalledTimes(2);

    await act(async () => {
      second.resolve(page([commit('bbbbbbb')], 1, false));
      await second.promise;
    });
    expect(result.current.commits.map((c) => c.hash)).toEqual(['bbbbbbb']);

    await act(async () => {
      first.resolve(page([commit('aaaaaaa')], 1, false));
      await first.promise;
    });
    expect(result.current.commits.map((c) => c.hash)).toEqual(['bbbbbbb']);
  });

  it('loadMore overlaps by one, dedupes by hash and honors has_more', async () => {
    const first = deferred<CommitLogPage>();
    const second = deferred<CommitLogPage>();
    const queryCommitLog = vi
      .fn()
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);
    const commands = setup(queryCommitLog);
    const { result } = renderHook(() => useCommitLogQuery({ ...baseProps, commands }));
    await act(async () => {});
    await act(async () => {
      first.resolve(page([commit('c1'), commit('c2')], 3, true));
      await first.promise;
    });
    expect(result.current.hasMore).toBe(true);

    await act(async () => {
      result.current.loadMore();
    });
    expect(queryCommitLog.mock.calls[1][0]).toMatchObject({ skip: 1, limit: 50 });

    await act(async () => {
      second.resolve(page([commit('c2'), commit('c3')], 3, false));
      await second.promise;
    });
    expect(result.current.commits.map((c) => c.hash)).toEqual(['c1', 'c2', 'c3']);
    expect(result.current.hasMore).toBe(false);
    expect(result.current.loadingMore).toBe(false);
  });

  it('resets commits when workspace changes and drops the old workspace response', async () => {
    const first = deferred<CommitLogPage>();
    const second = deferred<CommitLogPage>();
    const queryCommitLog = vi
      .fn()
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);
    const commands = setup(queryCommitLog);
    const { result, rerender } = renderHook(
      ({ workspaceKey }: { workspaceKey: WorkspaceKey }) =>
        useCommitLogQuery({ ...baseProps, commands, workspaceKey }),
      { initialProps: { workspaceKey: W1 } },
    );
    await act(async () => {});

    rerender({ workspaceKey: W2 });
    await act(async () => {});
    expect(result.current.commits).toEqual([]);
    expect(queryCommitLog).toHaveBeenCalledTimes(2);

    await act(async () => {
      first.resolve(page([commit('old')], 1, false));
      await first.promise;
    });
    expect(result.current.commits).toEqual([]);

    await act(async () => {
      second.resolve(page([commit('new')], 1, false));
      await second.promise;
    });
    expect(result.current.commits.map((c) => c.hash)).toEqual(['new']);
  });

  it('clearing search applies immediately without waiting for the debounce', async () => {
    vi.useFakeTimers();
    const queryCommitLog = vi.fn().mockResolvedValue(page([], 0, false));
    const commands = setup(queryCommitLog);
    const { rerender } = renderHook(
      ({ search }: { search: string }) => useCommitLogQuery({ ...baseProps, commands, search }),
      { initialProps: { search: 'fix' } },
    );
    await act(async () => {});
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
    });
    queryCommitLog.mockClear();

    rerender({ search: '' });
    await act(async () => {});
    expect(queryCommitLog).toHaveBeenCalledTimes(1);
    expect(queryCommitLog.mock.calls[0][0]).toMatchObject({ search: null });
  });

  it('passes ref_scope to the query when a branch scope is selected', async () => {
    const queryCommitLog = vi.fn().mockResolvedValue(page([], 0, false));
    const commands = setup(queryCommitLog);
    const { rerender } = renderHook(
      ({ refScope }: { refScope: 'all' | 'local' | 'remote' | null }) =>
        useCommitLogQuery({ ...baseProps, commands, refScope }),
      { initialProps: { refScope: 'all' as 'all' | 'local' | 'remote' | null } },
    );
    await act(async () => {});
    expect(queryCommitLog.mock.calls[0][0]).toMatchObject({
      revision: null,
      ref_scope: 'all',
    });
    rerender({ refScope: 'local' });
    await act(async () => {});
    expect(queryCommitLog).toHaveBeenLastCalledWith(
      expect.objectContaining({ revision: null, ref_scope: 'local' }),
    );
  });

  it('does not query while disabled', async () => {
    const queryCommitLog = vi.fn().mockResolvedValue(page([], 0, false));
    const commands = setup(queryCommitLog);
    const { rerender } = renderHook(
      ({ enabled }: { enabled: boolean }) => useCommitLogQuery({ ...baseProps, commands, enabled }),
      { initialProps: { enabled: false } },
    );
    await act(async () => {});
    expect(queryCommitLog).not.toHaveBeenCalled();
    rerender({ enabled: true });
    await act(async () => {});
    expect(queryCommitLog).toHaveBeenCalledTimes(1);
  });
});
