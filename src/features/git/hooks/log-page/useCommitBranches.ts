import { useEffect, useRef, useState } from 'react';

import type { ProjectCommands } from '@/shared/types/activeProject';

/**
 * Branches containing the selected commit (`git branch --all --contains`).
 * Resets to `[]` when the hash/commands change; stale responses are discarded.
 */
export function useCommitBranches(
  commands: ProjectCommands | null,
  selectedHash: string | null,
  enabled = true,
): string[] {
  const [branches, setBranches] = useState<string[]>([]);
  const seqRef = useRef(0);

  /* eslint-disable react-hooks/set-state-in-effect -- hash/commands change resets branch list */
  useEffect(() => {
    const seq = ++seqRef.current;
    if (!commands || !selectedHash || !enabled) {
      setBranches([]);
      return () => {};
    }
    commands
      .getCommitBranches(selectedHash)
      .then((next) => {
        if (seq !== seqRef.current) return;
        setBranches(next);
      })
      .catch(() => {
        if (seq !== seqRef.current) return;
        setBranches([]);
      });
    return () => {
      if (seq === seqRef.current) seqRef.current += 1;
    };
  }, [commands, selectedHash, enabled]);
  /* eslint-enable react-hooks/set-state-in-effect */

  return branches;
}
