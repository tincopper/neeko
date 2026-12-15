import { act, renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import type { WorkspaceKey } from '@/shared/utils/workspaceRef';

import { useGitLogFilters } from '../useGitLogFilters';

const W1 = 'p1:main' as WorkspaceKey;
const W2 = 'p2:main' as WorkspaceKey;

describe('useGitLogFilters', () => {
  it('defaults to HEAD (current branch) and derives query fields', () => {
    const { result } = renderHook(() => useGitLogFilters(W1));
    expect(result.current.branchFilter).toEqual({ kind: 'head' });
    expect(result.current.revision).toBeNull();
    expect(result.current.refScope).toBeNull();
    expect(result.current.since).toBeNull();
    expect(result.current.hasActiveFilters).toBe(false);

    act(() => result.current.setBranchFilter({ kind: 'ref', name: 'main', refKind: 'local' }));
    expect(result.current.revision).toBe('main');
    expect(result.current.refScope).toBeNull();
    expect(result.current.hasActiveFilters).toBe(true);

    act(() => result.current.setBranchFilter({ kind: 'all' }));
    expect(result.current.revision).toBeNull();
    expect(result.current.refScope).toBe('all');
    expect(result.current.hasActiveFilters).toBe(true);

    act(() => result.current.setDatePreset('7d'));
    expect(result.current.since).not.toBeNull();
  });

  it('clearFilters resets every filter to HEAD and workspace changes reset local state', () => {
    const { result, rerender } = renderHook(
      ({ key }: { key: WorkspaceKey }) => useGitLogFilters(key),
      { initialProps: { key: W1 } },
    );
    act(() => {
      result.current.setBranchFilter({ kind: 'local' });
      result.current.setSearchInput('fix');
      result.current.setAuthor('Alice');
      result.current.setDatePreset('30d');
      result.current.setPath('src');
    });
    expect(result.current.hasActiveFilters).toBe(true);
    act(() => result.current.clearFilters());
    expect(result.current.branchFilter).toEqual({ kind: 'head' });
    expect(result.current.revision).toBeNull();
    expect(result.current.refScope).toBeNull();
    expect(result.current.searchInput).toBe('');
    expect(result.current.author).toBeNull();
    expect(result.current.datePreset).toBe('all');
    expect(result.current.path).toBeNull();

    act(() => {
      result.current.setBranchFilter({ kind: 'remote' });
      result.current.setSearchInput('x');
    });
    rerender({ key: W2 });
    expect(result.current.branchFilter).toEqual({ kind: 'head' });
    expect(result.current.searchInput).toBe('');
  });
});
