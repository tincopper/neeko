import { useCallback, useEffect, useMemo, useState } from 'react';

import type { WorkspaceKey } from '@/shared/utils/workspaceRef';

import {
  branchFilterKey,
  branchFilterQuery,
  DEFAULT_BRANCH_FILTER,
  datePresetToSince,
  type BranchFilter,
  type DatePreset,
} from '../../components/log-page/filterUtils';

export interface GitLogFiltersState {
  branchFilter: BranchFilter;
  setBranchFilter: (filter: BranchFilter) => void;
  searchInput: string;
  setSearchInput: (value: string) => void;
  author: string | null;
  setAuthor: (author: string | null) => void;
  datePreset: DatePreset;
  setDatePreset: (preset: DatePreset) => void;
  path: string | null;
  setPath: (path: string | null) => void;
  /** Derived backend query fields. */
  revision: string | null;
  refScope: 'all' | 'local' | 'remote' | null;
  since: string | null;
  clearFilters: () => void;
  hasActiveFilters: boolean;
  listResetKey: string;
}

/** Local toolbar filter state for the Git log panel; resets on workspace identity changes. */
export function useGitLogFilters(workspaceKey: WorkspaceKey): GitLogFiltersState {
  const [branchFilter, setBranchFilter] = useState<BranchFilter>(DEFAULT_BRANCH_FILTER);
  const [searchInput, setSearchInput] = useState('');
  const [author, setAuthor] = useState<string | null>(null);
  const [datePreset, setDatePreset] = useState<DatePreset>('all');
  const [path, setPath] = useState<string | null>(null);

  /* eslint-disable react-hooks/set-state-in-effect -- external workspace identity change resets local filter state */
  useEffect(() => {
    setBranchFilter(DEFAULT_BRANCH_FILTER);
    setSearchInput('');
    setAuthor(null);
    setDatePreset('all');
    setPath(null);
  }, [workspaceKey]);
  /* eslint-enable react-hooks/set-state-in-effect */

  const since = useMemo(() => datePresetToSince(datePreset), [datePreset]);
  const { revision, ref_scope: refScope } = branchFilterQuery(branchFilter);

  const clearFilters = useCallback(() => {
    setBranchFilter(DEFAULT_BRANCH_FILTER);
    setSearchInput('');
    setAuthor(null);
    setDatePreset('all');
    setPath(null);
  }, []);

  const hasActiveFilters = Boolean(
    branchFilter.kind !== 'head' || searchInput.trim() || author || datePreset !== 'all' || path,
  );
  const listResetKey = `${workspaceKey}|${branchFilterKey(branchFilter)}|${searchInput.trim()}|${author ?? ''}|${datePreset}|${path ?? ''}`;

  return {
    branchFilter,
    setBranchFilter,
    searchInput,
    setSearchInput,
    author,
    setAuthor,
    datePreset,
    setDatePreset,
    path,
    setPath,
    revision,
    refScope,
    since,
    clearFilters,
    hasActiveFilters,
    listResetKey,
  };
}
