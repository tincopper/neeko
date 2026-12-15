import { useEffect, useRef, useState } from 'react';

import type { ProjectCommands } from '@/shared/types/activeProject';

export interface GitLogFilterOptionsState {
  authors: string[];
  currentAuthor: string | null;
  paths: string[];
}

const EMPTY_OPTIONS: GitLogFilterOptionsState = { authors: [], currentAuthor: null, paths: [] };

/**
 * Author list, current git user and top-level path options for the current revision range.
 * Resets to empty when commands / revision change; stale responses are discarded.
 */
export function useGitLogFilterOptions(
  commands: ProjectCommands | null,
  revision: string | null,
  enabled = true,
): GitLogFilterOptionsState {
  const [options, setOptions] = useState<GitLogFilterOptionsState>(EMPTY_OPTIONS);
  const seqRef = useRef(0);

  /* eslint-disable react-hooks/set-state-in-effect -- revision/commands change resets filter options */
  useEffect(() => {
    const seq = ++seqRef.current;
    if (!commands || !enabled) {
      setOptions(EMPTY_OPTIONS);
      return () => {};
    }
    commands
      .getGitLogFilterOptions(revision)
      .then((next) => {
        if (seq !== seqRef.current) return;
        setOptions({
          authors: next.authors ?? [],
          currentAuthor: next.current_author ?? null,
          paths: next.paths ?? [],
        });
      })
      .catch(() => {
        if (seq !== seqRef.current) return;
        setOptions(EMPTY_OPTIONS);
      });
    return () => {
      if (seq === seqRef.current) seqRef.current += 1;
    };
  }, [commands, revision, enabled]);
  /* eslint-enable react-hooks/set-state-in-effect */

  return options;
}
