import { act, renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import type { GitRefTree } from '@/features/git/types';
import type { ProjectCommands } from '@/shared/types/activeProject';
import type { WorkspaceKey } from '@/shared/utils/workspaceRef';

import { useGitRefTree } from '../useGitRefTree';

const TREE: GitRefTree = {
  current_branch: 'main',
  locals: [{ name: 'main', kind: 'local', target_hash: 'a' }],
  remotes: [],
  tags: [],
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

const W1 = 'p1:main' as WorkspaceKey;
const W2 = 'p2:main' as WorkspaceKey;

describe('useGitRefTree', () => {
  it('loads when enabled and exposes the tree', async () => {
    const getGitRefTree = vi.fn().mockResolvedValue(TREE);
    const commands = { getGitRefTree } as unknown as ProjectCommands;
    const { result } = renderHook(() => useGitRefTree(commands, true, W1));
    await act(async () => {});
    expect(getGitRefTree).toHaveBeenCalledTimes(1);
    expect(result.current.tree).toEqual(TREE);
    expect(result.current.loading).toBe(false);
  });

  it('does not fetch when disabled or missing workspace', async () => {
    const getGitRefTree = vi.fn().mockResolvedValue(TREE);
    const commands = { getGitRefTree } as unknown as ProjectCommands;
    const { result, rerender } = renderHook(
      ({ enabled, key }: { enabled: boolean; key: WorkspaceKey | null }) =>
        useGitRefTree(commands, enabled, key),
      { initialProps: { enabled: false, key: W1 as WorkspaceKey | null } },
    );
    await act(async () => {});
    expect(getGitRefTree).not.toHaveBeenCalled();
    rerender({ enabled: true, key: null });
    await act(async () => {});
    expect(getGitRefTree).not.toHaveBeenCalled();
    expect(result.current.tree).toBeNull();
  });

  it('resets and reloads on workspace change, discarding stale responses', async () => {
    const first = deferred<GitRefTree>();
    const second = deferred<GitRefTree>();
    const getGitRefTree = vi
      .fn()
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);
    const commands = { getGitRefTree } as unknown as ProjectCommands;
    const { result, rerender } = renderHook(
      ({ key }: { key: WorkspaceKey }) => useGitRefTree(commands, true, key),
      { initialProps: { key: W1 } },
    );
    await act(async () => {});
    rerender({ key: W2 });
    await act(async () => {});

    await act(async () => {
      first.resolve({ ...TREE, current_branch: 'old' });
      await first.promise;
    });
    expect(result.current.tree).toBeNull();

    await act(async () => {
      second.resolve({ ...TREE, current_branch: 'new' });
      await second.promise;
    });
    expect(result.current.tree?.current_branch).toBe('new');
  });

  it('refresh triggers a new load', async () => {
    const getGitRefTree = vi.fn().mockResolvedValue(TREE);
    const commands = { getGitRefTree } as unknown as ProjectCommands;
    const { result } = renderHook(() => useGitRefTree(commands, true, W1));
    await act(async () => {});
    act(() => result.current.refresh());
    await act(async () => {});
    expect(getGitRefTree).toHaveBeenCalledTimes(2);
  });
});
