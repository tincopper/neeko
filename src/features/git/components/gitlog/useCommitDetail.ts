import { useCallback, useEffect, useRef, useState } from 'react';

import type { CommitDetail, CommitFileChange } from '@/features/git/types';
import type { ProjectCommands } from '@/shared/types/activeProject';

import { errorText } from '../log-page/filterUtils';

import type { CommitDetailData } from './types';

/**
 * Load commit detail + changed files for the selected commit.
 *
 * `resetKey` (workspace / worktree identity) participates in the load key so a workspace
 * switch never shows another unit's cached detail even if the same hash exists in both.
 * Stale responses are discarded via a sequence guard.
 */
export function useCommitDetail(
  commands: ProjectCommands | null,
  commitHash: string | null,
  resetKey: string | null = null,
): CommitDetailData {
  const [detail, setDetail] = useState<CommitDetail | null>(null);
  const [files, setFiles] = useState<CommitFileChange[]>([]);
  const [loadedKey, setLoadedKey] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const seqRef = useRef(0);
  const key = commitHash ? `${resetKey ?? ''}:${commitHash}` : null;

  /* eslint-disable react-hooks/set-state-in-effect -- external commands/hash change resets the load state */
  useEffect(() => {
    const seq = ++seqRef.current;
    setError(null);
    if (!commands || !commitHash || !key) {
      setDetail(null);
      setFiles([]);
      setLoadedKey(null);
      setLoading(false);
      return () => {};
    }
    setLoading(true);
    Promise.all([commands.getCommitDetail(commitHash), commands.getCommitFiles(commitHash)])
      .then(([detailResult, filesResult]) => {
        if (seq !== seqRef.current) return;
        setDetail(detailResult);
        setFiles(filesResult);
        setLoadedKey(key);
        setLoading(false);
      })
      .catch((err: unknown) => {
        if (seq !== seqRef.current) return;
        setError(errorText(err));
        setLoading(false);
      });
    return () => {
      if (seq === seqRef.current) seqRef.current += 1;
    };
  }, [commands, commitHash, key, tick]);
  /* eslint-enable react-hooks/set-state-in-effect */

  const retry = useCallback(() => setTick((t) => t + 1), []);
  const hasData = key !== null && loadedKey === key;
  const pending = commitHash !== null && !hasData && !error;

  return {
    detail: hasData ? detail : null,
    files: hasData ? files : [],
    loading: loading || pending,
    error,
    retry,
  };
}
