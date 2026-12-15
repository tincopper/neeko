import { useCallback, useEffect, useRef, useState } from 'react';

import type { ProjectCommands } from '@/shared/types/activeProject';

export interface HeadHashState {
  headHash: string | null;
  refresh: () => void;
}

/**
 * Read the current HEAD commit hash (`commands.getHeadHash()`), the authoritative
 * predicate for HEAD-only commit actions (Undo Commit).
 *
 * `refreshKey` is an opaque trigger: when its identity changes (e.g. the commit
 * list reloads after a write or a manual refresh), HEAD is re-read. Failures
 * collapse to `null` (no HEAD-dependent action enabled) instead of surfacing an
 * error — the menu still works for every non-HEAD action.
 */
export function useHeadHash(commands: ProjectCommands | null, refreshKey?: unknown): HeadHashState {
  const [headHash, setHeadHash] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const seqRef = useRef(0);

  /* eslint-disable react-hooks/set-state-in-effect -- commands / refreshKey change resets the HEAD hash */
  useEffect(() => {
    void refreshKey;
    const seq = ++seqRef.current;
    if (!commands) {
      setHeadHash(null);
      return () => {};
    }
    commands
      .getHeadHash()
      .then((next) => {
        if (seq !== seqRef.current) return;
        setHeadHash(next);
      })
      .catch(() => {
        if (seq !== seqRef.current) return;
        setHeadHash(null);
      });
    return () => {
      if (seq === seqRef.current) seqRef.current += 1;
    };
  }, [commands, refreshKey, tick]);
  /* eslint-enable react-hooks/set-state-in-effect */

  const refresh = useCallback(() => setTick((t) => t + 1), []);

  return { headHash, refresh };
}
