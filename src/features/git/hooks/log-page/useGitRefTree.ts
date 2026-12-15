import { useCallback, useEffect, useRef, useState } from 'react';

import type { GitRefTree } from '@/features/git/types';
import type { ProjectCommands } from '@/shared/types/activeProject';
import type { WorkspaceKey } from '@/shared/utils/workspaceRef';

import { errorText } from '../../components/log-page/filterUtils';

export interface GitRefTreeState {
  tree: GitRefTree | null;
  loading: boolean;
  error: string | null;
  refresh: () => void;
}

/**
 * Load the ref tree (local / remote / tag refs + current branch) for the active workspace.
 * Workspace changes reset the tree; `enabled=false` skips fetching.
 */
export function useGitRefTree(
  commands: ProjectCommands | null,
  enabled: boolean,
  workspaceKey: WorkspaceKey | null,
): GitRefTreeState {
  const [treeState, setTreeState] = useState<{ key: WorkspaceKey; tree: GitRefTree } | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const seqRef = useRef(0);

  /* eslint-disable react-hooks/set-state-in-effect -- workspace/commands change resets the ref tree load state */
  useEffect(() => {
    const seq = ++seqRef.current;
    if (!commands || !enabled || !workspaceKey) {
      setTreeState(null);
      setLoading(false);
      setError(null);
      return () => {};
    }
    setError(null);
    setLoading(true);
    commands
      .getGitRefTree()
      .then((next) => {
        if (seq !== seqRef.current) return;
        setTreeState({ key: workspaceKey, tree: next });
        setLoading(false);
      })
      .catch((err: unknown) => {
        if (seq !== seqRef.current) return;
        setTreeState(null);
        setError(errorText(err));
        setLoading(false);
      });
    return () => {
      if (seq === seqRef.current) seqRef.current += 1;
    };
  }, [commands, enabled, workspaceKey, tick]);
  /* eslint-enable react-hooks/set-state-in-effect */

  const refresh = useCallback(() => setTick((t) => t + 1), []);

  // Key-matched projection: a workspace switch hides the previous unit's tree immediately
  // (before the effect resets state) so the default branch never leaks across workspaces.
  const tree = treeState && treeState.key === workspaceKey ? treeState.tree : null;

  return { tree, loading, error, refresh };
}
