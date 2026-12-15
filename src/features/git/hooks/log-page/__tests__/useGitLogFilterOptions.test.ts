import { act, renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import type { ProjectCommands } from '@/shared/types/activeProject';

import { useGitLogFilterOptions } from '../useGitLogFilterOptions';

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

describe('useGitLogFilterOptions', () => {
  it('loads authors, current author and paths, resetting on change with stale guard', async () => {
    const first = deferred<{
      authors: string[];
      current_author?: string | null;
      paths?: string[];
    }>();
    const second = deferred<{
      authors: string[];
      current_author?: string | null;
      paths?: string[];
    }>();
    const getGitLogFilterOptions = vi
      .fn()
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);
    const commands = { getGitLogFilterOptions } as unknown as ProjectCommands;
    const { result, rerender } = renderHook(
      ({ revision }: { revision: string | null }) =>
        useGitLogFilterOptions(commands, revision, true),
      { initialProps: { revision: null as string | null } },
    );
    await act(async () => {});
    rerender({ revision: 'main' });
    await act(async () => {});
    expect(getGitLogFilterOptions).toHaveBeenLastCalledWith('main');

    await act(async () => {
      first.resolve({ authors: ['Old'], current_author: 'Old', paths: ['old'] });
      await first.promise;
    });
    expect(result.current.authors).toEqual([]);
    expect(result.current.currentAuthor).toBeNull();
    expect(result.current.paths).toEqual([]);

    await act(async () => {
      second.resolve({
        authors: ['Alice', 'Bob'],
        current_author: 'Alice',
        paths: ['docs', 'src'],
      });
      await second.promise;
    });
    expect(result.current).toEqual({
      authors: ['Alice', 'Bob'],
      currentAuthor: 'Alice',
      paths: ['docs', 'src'],
    });
  });

  it('does not fetch when disabled', async () => {
    const getGitLogFilterOptions = vi.fn().mockResolvedValue({ authors: ['Alice'] });
    const commands = { getGitLogFilterOptions } as unknown as ProjectCommands;
    const { result } = renderHook(() => useGitLogFilterOptions(commands, null, false));
    await act(async () => {});
    expect(getGitLogFilterOptions).not.toHaveBeenCalled();
    expect(result.current.authors).toEqual([]);
  });
});
