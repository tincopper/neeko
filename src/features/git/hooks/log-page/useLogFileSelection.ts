import { useCallback, useEffect, useState } from 'react';

import type { CommitFileChange } from '@/features/git/types';

export interface LogFileSelection {
  activeFilePath: string | null;
  selectedPaths: ReadonlySet<string>;
  selectFile: (path: string, multi: boolean) => void;
  moveActive: (delta: number) => void;
  ensureActive: () => void;
  reset: () => void;
}

const EMPTY_SET: ReadonlySet<string> = new Set();

/**
 * File selection state for the commit detail file list.
 *
 * - plain click replaces the selection with that file;
 * - ⌘/Ctrl click toggles the file in the selection (active follows the last toggled-on);
 * - `moveActive` walks the list with keyboard arrows and selects the active file;
 * - the whole selection resets whenever `resetKey` (workspace + commit) changes.
 */
export function useLogFileSelection(
  files: CommitFileChange[],
  resetKey: string | null,
): LogFileSelection {
  const [activeFilePath, setActiveFilePath] = useState<string | null>(null);
  const [selectedPaths, setSelectedPaths] = useState<ReadonlySet<string>>(EMPTY_SET);

  const reset = useCallback(() => {
    setActiveFilePath(null);
    setSelectedPaths(EMPTY_SET);
  }, []);

  /* eslint-disable react-hooks/set-state-in-effect -- selecting another commit resets the file selection */
  useEffect(() => {
    setActiveFilePath(null);
    setSelectedPaths(EMPTY_SET);
  }, [resetKey]);
  /* eslint-enable react-hooks/set-state-in-effect */

  const selectFile = useCallback(
    (path: string, multi: boolean) => {
      if (!multi) {
        // Clicking an already-selected file inside a multi-selection keeps the selection
        // (so double-clicking a member opens the combined diff of the selected subset).
        if (selectedPaths.size > 1 && selectedPaths.has(path)) {
          setActiveFilePath(path);
          return;
        }
        setActiveFilePath(path);
        setSelectedPaths(new Set([path]));
        return;
      }
      const next = new Set(selectedPaths);
      if (next.has(path)) {
        next.delete(path);
        setActiveFilePath(next.size > 0 ? Array.from(next)[next.size - 1] : null);
      } else {
        next.add(path);
        setActiveFilePath(path);
      }
      setSelectedPaths(next);
    },
    [selectedPaths],
  );

  const moveActive = useCallback(
    (delta: number) => {
      if (files.length === 0) return;
      const currentIdx = activeFilePath ? files.findIndex((f) => f.path === activeFilePath) : -1;
      let nextIdx: number;
      if (currentIdx < 0) {
        nextIdx = delta >= 0 ? 0 : files.length - 1;
      } else {
        nextIdx = Math.min(files.length - 1, Math.max(0, currentIdx + delta));
      }
      const nextPath = files[nextIdx]?.path ?? null;
      if (!nextPath) return;
      setActiveFilePath(nextPath);
      setSelectedPaths(new Set([nextPath]));
    },
    [files, activeFilePath],
  );

  const ensureActive = useCallback(() => {
    if (files.length === 0 || activeFilePath) return;
    const first = files[0].path;
    setActiveFilePath(first);
    setSelectedPaths(new Set([first]));
  }, [files, activeFilePath]);

  return { activeFilePath, selectedPaths, selectFile, moveActive, ensureActive, reset };
}
