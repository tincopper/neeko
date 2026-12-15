import { useCallback, useEffect, useRef, useState } from 'react';

import type { CommitEntry, CommitLogQuery } from '@/features/git/types';
import type { ProjectCommands } from '@/shared/types/activeProject';
import type { WorkspaceKey } from '@/shared/utils/workspaceRef';

import { errorText, normalizeSearchInput } from '../../components/log-page/filterUtils';

const DEFAULT_PAGE_SIZE = 50;
const DEFAULT_DEBOUNCE_MS = 250;

export interface UseCommitLogQueryOptions {
  commands: ProjectCommands | null;
  enabled: boolean;
  workspaceKey: WorkspaceKey | null;
  revision: string | null;
  /** Branch scope selector (`all` / `local` / `remote`); mutually exclusive with revision. */
  refScope?: 'all' | 'local' | 'remote' | null;
  /** Raw search input; debounced internally (250ms). Clearing applies immediately. */
  search: string;
  author: string | null;
  since: string | null;
  until: string | null;
  path: string | null;
  pageSize?: number;
  debounceMs?: number;
}

export interface CommitLogQueryState {
  commits: CommitEntry[];
  total: number;
  loading: boolean;
  loadingMore: boolean;
  error: string | null;
  hasMore: boolean;
  refresh: () => void;
  loadMore: () => void;
}

function mergeByHash(prev: CommitEntry[], incoming: CommitEntry[]): CommitEntry[] {
  const seen = new Set(prev.map((c) => c.hash));
  const out = prev.slice();
  for (const commit of incoming) {
    if (seen.has(commit.hash)) continue;
    seen.add(commit.hash);
    out.push(commit);
  }
  return out;
}

/**
 * Filtered + paginated commit query state.
 *
 * - search is debounced (clearing it requests immediately);
 * - stale responses are discarded via a monotonically increasing sequence guard;
 * - workspace / filter changes reset the list and reload the first page;
 * - `loadMore` overlaps by 1 (graph continuity) and dedupes by hash.
 */
export function useCommitLogQuery({
  commands,
  enabled,
  workspaceKey,
  revision,
  refScope = null,
  search: rawSearch,
  author,
  since,
  until,
  path,
  pageSize = DEFAULT_PAGE_SIZE,
  debounceMs = DEFAULT_DEBOUNCE_MS,
}: UseCommitLogQueryOptions): CommitLogQueryState {
  const [debouncedSearch, setDebouncedSearch] = useState(rawSearch);
  const [commits, setCommits] = useState<CommitEntry[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [tick, setTick] = useState(0);
  const seqRef = useRef(0);
  const lastWorkspaceRef = useRef<WorkspaceKey | null>(workspaceKey);
  const lastCommandsRef = useRef<ProjectCommands | null>(commands);

  // Debounce raw search input; clearing applies immediately.
  /* eslint-disable react-hooks/set-state-in-effect -- debounce timer / immediate clear syncs input state */
  useEffect(() => {
    if (rawSearch === debouncedSearch) return () => {};
    if (rawSearch.trim() === '') {
      setDebouncedSearch(rawSearch);
      return () => {};
    }
    const timer = setTimeout(() => setDebouncedSearch(rawSearch), debounceMs);
    return () => clearTimeout(timer);
  }, [rawSearch, debouncedSearch, debounceMs]);
  /* eslint-enable react-hooks/set-state-in-effect */

  const search = normalizeSearchInput(debouncedSearch);

  /* eslint-disable react-hooks/set-state-in-effect -- workspace/filter change starts a new query generation */
  useEffect(() => {
    const seq = ++seqRef.current;
    const workspaceChanged =
      lastWorkspaceRef.current !== workspaceKey || lastCommandsRef.current !== commands;
    lastWorkspaceRef.current = workspaceKey;
    lastCommandsRef.current = commands;
    // Workspace / commands changes must clear the previous unit's list immediately (no
    // cross-workspace flash). Filter changes keep the old rows until the new page lands so
    // the container can preserve the selection if it is still in the results.
    if (workspaceChanged) {
      setCommits([]);
      setTotal(0);
      setHasMore(false);
    }
    setError(null);
    setLoadingMore(false);
    if (!commands || !enabled || !workspaceKey) {
      setCommits([]);
      setTotal(0);
      setHasMore(false);
      setLoading(false);
      return () => {};
    }
    setLoading(true);
    const query: CommitLogQuery = {
      revision,
      ref_scope: refScope,
      search,
      author,
      since,
      until,
      path,
      skip: 0,
      limit: pageSize,
    };
    commands
      .queryCommitLog(query)
      .then((page) => {
        if (seq !== seqRef.current) return;
        setCommits(page.commits);
        setTotal(page.total);
        setHasMore(page.has_more);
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
  }, [
    commands,
    enabled,
    workspaceKey,
    revision,
    refScope,
    search,
    author,
    since,
    until,
    path,
    pageSize,
    tick,
  ]);
  /* eslint-enable react-hooks/set-state-in-effect */

  const refresh = useCallback(() => setTick((t) => t + 1), []);

  const loadMore = useCallback(() => {
    if (!commands || !enabled || !workspaceKey) return;
    if (loading || loadingMore || !hasMore) return;
    const seq = seqRef.current;
    const skip = commits.length > 0 ? commits.length - 1 : 0;
    setLoadingMore(true);
    const query: CommitLogQuery = {
      revision,
      ref_scope: refScope,
      search,
      author,
      since,
      until,
      path,
      skip,
      limit: pageSize,
    };
    commands
      .queryCommitLog(query)
      .then((page) => {
        if (seq !== seqRef.current) return;
        setCommits((prev) => mergeByHash(prev, page.commits));
        setTotal(page.total);
        setHasMore(page.has_more);
        setLoadingMore(false);
      })
      .catch((err: unknown) => {
        if (seq !== seqRef.current) return;
        setError(errorText(err));
        setLoadingMore(false);
      });
  }, [
    commands,
    enabled,
    workspaceKey,
    loading,
    loadingMore,
    hasMore,
    commits.length,
    revision,
    refScope,
    search,
    author,
    since,
    until,
    path,
    pageSize,
  ]);

  return { commits, total, loading, loadingMore, error, hasMore, refresh, loadMore };
}
