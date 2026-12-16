import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { usePanelRef } from 'react-resizable-panels';

import type { GitRefEntry } from '@/features/git/types';
import { useDragResize } from '@/shared/hooks/useDragResize';
import { usePersistedSplit } from '@/shared/hooks/usePersistedSplit';
import { useGitStore } from '@/shared/store/gitStore';
import type { ConnectionContext } from '@/shared/types';
import type { ProjectCommands } from '@/shared/types/activeProject';
import { WorkspaceSession, type ProjectId, type WorkspaceKey } from '@/shared/utils/workspaceRef';

import { useCommitDetail } from '../../components/gitlog/useCommitDetail';
import { useBranchContextMenu } from '../useBranchContextMenu';
import { useCommitContextMenu } from '../useCommitContextMenu';

import { useCommitBranches } from './useCommitBranches';
import { useCommitLogQuery } from './useCommitLogQuery';
import { useGitLogFilterOptions } from './useGitLogFilterOptions';
import { useGitLogFilters } from './useGitLogFilters';
import { useGitRefTree } from './useGitRefTree';
import { useLogDiffOpen } from './useLogDiffOpen';
import { useLogFileSelection } from './useLogFileSelection';
import { useLogKeyboardNav, type LogFocusZone } from './useLogKeyboardNav';

const SPLIT_ID = 'neeko-git-log-split';
export const SIDEBAR_PANEL_ID = 'git-log-sidebar';
export const MAIN_PANEL_ID = 'git-log-main';
export const DETAIL_PANEL_ID = 'git-log-detail';
const SPLIT_PANEL_IDS = [SIDEBAR_PANEL_ID, MAIN_PANEL_ID, DETAIL_PANEL_ID];

export interface GitLogPanelDataOptions {
  projectId: ProjectId;
  commands: ProjectCommands;
  workspaceKey: WorkspaceKey;
  connectionContext: ConnectionContext | null;
  checkoutPath: string | null;
}

/** State/data orchestration for the bottom Git log panel (keeps the panel component thin). */
export function useGitLogPanelData({
  projectId,
  commands,
  workspaceKey,
  connectionContext,
  checkoutPath,
}: GitLogPanelDataOptions) {
  const aheadBehind = useGitStore((s) =>
    workspaceKey ? (s.aheadBehind[workspaceKey] ?? null) : null,
  );
  const refTree = useGitRefTree(commands, true, workspaceKey);
  const filters = useGitLogFilters(workspaceKey);
  const {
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
  } = filters;

  const [selectedHash, setSelectedHash] = useState<string | null>(null);
  const [focusZone, setFocusZone] = useState<LogFocusZone>('commits');
  const [expandedMessage, setExpandedMessage] = useState(false);
  const [filesCollapsed, setFilesCollapsed] = useState(false);
  const panelRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const sidebarPanelRef = usePanelRef();
  const layout = usePersistedSplit(SPLIT_ID, SPLIT_PANEL_IDS);

  const filterOptions = useGitLogFilterOptions(commands, revision, true);
  const query = useCommitLogQuery({
    commands,
    enabled: true,
    workspaceKey,
    revision,
    refScope,
    search: searchInput,
    author,
    since,
    until: null,
    path,
  });
  const detail = useCommitDetail(commands, selectedHash, workspaceKey);
  const branches = useCommitBranches(commands, selectedHash, true);
  const fileSelection = useLogFileSelection(detail.files, `${workspaceKey}:${selectedHash ?? ''}`);
  const { openPaths } = useLogDiffOpen(
    projectId,
    selectedHash,
    detail.files,
    connectionContext,
    checkoutPath,
  );

  const panelResize = useDragResize({
    storageKey: 'neeko.gitLog.panelHeight',
    defaultSize: 480,
    min: 240,
    max: () => Math.floor(window.innerHeight * 0.7),
    axis: 'vertical',
    cursor: 'row-resize',
  });

  // Workspace switch: reset selection + panel-local view state (filters reset in useGitLogFilters).
  /* eslint-disable react-hooks/set-state-in-effect -- external workspace identity change resets local panel state */
  useEffect(() => {
    setSelectedHash(null);
    setFocusZone('commits');
    setExpandedMessage(false);
    setFilesCollapsed(false);
  }, [workspaceKey]);
  /* eslint-enable react-hooks/set-state-in-effect */

  // Keep the selection stable when it is still in the new results, otherwise pick the first.
  /* eslint-disable react-hooks/set-state-in-effect -- reconcile selection with newly arrived results */
  useEffect(() => {
    if (query.commits.length === 0) {
      if (selectedHash !== null) setSelectedHash(null);
      return;
    }
    if (!selectedHash || !query.commits.some((c) => c.hash === selectedHash)) {
      setSelectedHash(query.commits[0].hash);
    }
  }, [query.commits, selectedHash]);
  /* eslint-enable react-hooks/set-state-in-effect */

  const handleSelectCommit = useCallback((hash: string) => {
    setSelectedHash(hash);
    setExpandedMessage(false);
    setFocusZone('commits');
  }, []);
  const handleFocusZoneChange = useCallback(
    (zone: LogFocusZone) => {
      setFocusZone(zone);
      if (zone === 'files') fileSelection.ensureActive();
    },
    [fileSelection],
  );
  const handleSelectRef = useCallback(
    (entry: GitRefEntry) => setBranchFilter({ kind: 'ref', name: entry.name, refKind: entry.kind }),
    [setBranchFilter],
  );
  const handleSelectHead = useCallback(() => setBranchFilter({ kind: 'head' }), [setBranchFilter]);
  const refreshRefTree = refTree.refresh;
  const refreshQuery = query.refresh;
  const handleRefresh = useCallback(() => {
    refreshRefTree();
    refreshQuery();
  }, [refreshRefTree, refreshQuery]);

  // Commit row right-click menu: shares the builder/hook with the Git Control History tab.
  const workspace = useMemo(
    () => WorkspaceSession.of(projectId, checkoutPath),
    [projectId, checkoutPath],
  );
  const commitMenu = useCommitContextMenu({
    commands,
    workspace,
    commits: query.commits,
    onRefresh: handleRefresh,
    onSelectCommit: handleSelectCommit,
  });
  // Ref-tree branch-row right-click: same builder/write orchestration as the
  // branch switcher, without push/pull (no credential/console host here).
  const branchMenu = useBranchContextMenu({
    commands,
    projectId,
    currentBranch: refTree.tree?.current_branch ?? '',
    onRefresh: handleRefresh,
  });
  const toggleFilesCollapsed = useCallback(() => setFilesCollapsed((v) => !v), []);
  const toggleSidebar = useCallback(() => {
    const panel = sidebarPanelRef.current;
    if (!panel) return;
    if (panel.isCollapsed()) panel.expand();
    else panel.collapse();
  }, [sidebarPanelRef]);
  const openSelectedPaths = useCallback(() => {
    const paths =
      fileSelection.selectedPaths.size > 0
        ? Array.from(fileSelection.selectedPaths)
        : fileSelection.activeFilePath
          ? [fileSelection.activeFilePath]
          : [];
    openPaths(paths);
  }, [fileSelection.selectedPaths, fileSelection.activeFilePath, openPaths]);

  useLogKeyboardNav({
    enabled: true,
    focusZone,
    commits: query.commits,
    selectedHash,
    files: detail.files,
    searchInputRef,
    panelRef,
    onSelectCommit: handleSelectCommit,
    onFocusZoneChange: handleFocusZoneChange,
    onMoveActiveFile: fileSelection.moveActive,
    onOpenActiveFile: openSelectedPaths,
  });

  return {
    aheadBehind,
    filters,
    setSearchInput,
    setAuthor,
    setDatePreset,
    setPath,
    setBranchFilter,
    clearFilters,
    hasActiveFilters,
    listResetKey,
    branchFilter,
    searchInput,
    author,
    datePreset,
    path,
    selectedHash,
    focusZone,
    expandedMessage,
    setExpandedMessage,
    filesCollapsed,
    panelRef,
    searchInputRef,
    sidebarPanelRef,
    layout,
    refTree,
    filterOptions,
    query,
    detail,
    branches,
    fileSelection,
    panelResize,
    handleSelectCommit,
    handleFocusZoneChange,
    handleSelectRef,
    handleSelectHead,
    handleRefresh,
    commitMenu,
    branchMenu,
    toggleFilesCollapsed,
    toggleSidebar,
    openPaths,
  };
}
