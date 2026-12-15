import { useCallback } from 'react';

import type { CommitFileChange, ConnectionContext } from '@/shared/types';
import type { ProjectId } from '@/shared/utils/workspaceRef';

import { useSingletonDiff } from '../useSingletonDiff';

/**
 * Open commit diff(s) in the main workspace diff tab from the Git log bottom panel.
 *
 * Single path → single-file diff; multiple paths → combined diff of only the selected
 * subset. Diff opens in the main workspace tab while the bottom panel stays mounted
 * (no bottom-panel / appView mutation here).
 */
export function useLogDiffOpen(
  projectId: ProjectId | undefined,
  commitHash: string | null,
  files: CommitFileChange[],
  connectionContext: ConnectionContext | null,
  activeCheckoutPath?: string | null,
) {
  const singleton = useSingletonDiff(
    projectId,
    commitHash,
    files,
    connectionContext,
    activeCheckoutPath,
  );
  const { openFileInDiff, openCombined } = singleton;

  const openPaths = useCallback(
    (paths: string[]) => {
      if (!commitHash || paths.length === 0) return;
      if (paths.length === 1) {
        openFileInDiff(paths[0]);
        return;
      }
      const selected = new Set(paths);
      const subset = files.filter((f) => selected.has(f.path));
      if (subset.length === 0) return;
      openCombined(subset[0].path, subset);
    },
    [commitHash, files, openFileInDiff, openCombined],
  );

  return { ...singleton, openPaths };
}
