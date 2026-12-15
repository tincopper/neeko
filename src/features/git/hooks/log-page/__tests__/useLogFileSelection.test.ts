import { act, renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import type { CommitFileChange } from '@/features/git/types';

import { useLogFileSelection } from '../useLogFileSelection';

function file(path: string): CommitFileChange {
  return { path, status: 'M', additions: 1, deletions: 0 };
}

const FILES = [file('a.ts'), file('b.ts'), file('c.ts')];

describe('useLogFileSelection', () => {
  it('plain click replaces the selection with a single file', () => {
    const { result } = renderHook(() => useLogFileSelection(FILES, 'c1'));
    act(() => result.current.selectFile('b.ts', false));
    expect(result.current.activeFilePath).toBe('b.ts');
    expect(Array.from(result.current.selectedPaths)).toEqual(['b.ts']);
  });

  it('⌘/Ctrl click toggles multi-selection and follows the last toggled file', () => {
    const { result } = renderHook(() => useLogFileSelection(FILES, 'c1'));
    act(() => result.current.selectFile('a.ts', false));
    act(() => result.current.selectFile('b.ts', true));
    expect(Array.from(result.current.selectedPaths)).toEqual(['a.ts', 'b.ts']);
    expect(result.current.activeFilePath).toBe('b.ts');

    act(() => result.current.selectFile('b.ts', true));
    expect(Array.from(result.current.selectedPaths)).toEqual(['a.ts']);
    expect(result.current.activeFilePath).toBe('a.ts');

    act(() => result.current.selectFile('a.ts', true));
    expect(result.current.selectedPaths.size).toBe(0);
    expect(result.current.activeFilePath).toBeNull();
  });

  it('plain click on a member of a multi-selection keeps the selection', () => {
    const { result } = renderHook(() => useLogFileSelection(FILES, 'c1'));
    act(() => result.current.selectFile('a.ts', false));
    act(() => result.current.selectFile('b.ts', true));
    act(() => result.current.selectFile('a.ts', false));
    expect(Array.from(result.current.selectedPaths)).toEqual(['a.ts', 'b.ts']);
    expect(result.current.activeFilePath).toBe('a.ts');
  });

  it('moveActive walks files, clamps at both ends and selects the active file', () => {
    const { result } = renderHook(() => useLogFileSelection(FILES, 'c1'));
    act(() => result.current.moveActive(1));
    expect(result.current.activeFilePath).toBe('a.ts');
    act(() => result.current.moveActive(1));
    expect(result.current.activeFilePath).toBe('b.ts');
    act(() => result.current.moveActive(-1));
    expect(result.current.activeFilePath).toBe('a.ts');
    act(() => result.current.moveActive(-1));
    expect(result.current.activeFilePath).toBe('a.ts');
    expect(Array.from(result.current.selectedPaths)).toEqual(['a.ts']);
  });

  it('resets selection when the reset key changes', () => {
    const { result, rerender } = renderHook(
      ({ key }: { key: string }) => useLogFileSelection(FILES, key),
      { initialProps: { key: 'c1' } },
    );
    act(() => result.current.selectFile('a.ts', false));
    expect(result.current.activeFilePath).toBe('a.ts');
    rerender({ key: 'c2' });
    expect(result.current.activeFilePath).toBeNull();
    expect(result.current.selectedPaths.size).toBe(0);
  });

  it('ensureActive selects the first file only when nothing is active', () => {
    const { result } = renderHook(() => useLogFileSelection(FILES, 'c1'));
    act(() => result.current.ensureActive());
    expect(result.current.activeFilePath).toBe('a.ts');
    act(() => result.current.selectFile('c.ts', false));
    act(() => result.current.ensureActive());
    expect(result.current.activeFilePath).toBe('c.ts');
  });
});
