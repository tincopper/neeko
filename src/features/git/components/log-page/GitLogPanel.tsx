import { useCallback } from 'react';

import type { CommitEntry } from '@/features/git/types';
import { useBottomPanelStore } from '@/shared/store/bottomPanelStore';
import type { ConnectionContext } from '@/shared/types';
import type { ProjectCommands } from '@/shared/types/activeProject';
import type { ProjectId, WorkspaceKey } from '@/shared/utils/workspaceRef';
import { Island } from '@/ui/Island';
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from '@/ui/Resizable';

import {
  DETAIL_PANEL_ID,
  MAIN_PANEL_ID,
  SIDEBAR_PANEL_ID,
  useGitLogPanelData,
} from '../../hooks/log-page/useGitLogPanelData';
import { BranchContextMenuHost } from '../BranchContextMenuHost';
import { CommitContextMenuHost } from '../commit-menu/CommitContextMenuHost';

import { CommitDetailPane } from './CommitDetailPane';
import { CommitRowsList } from './CommitRowsList';
import { GitLogActivityRail } from './GitLogActivityRail';
import { GitLogPanelDragHandle, GitLogPanelHeader } from './GitLogPanelChrome';
import { GitLogRefSidebar } from './GitLogRefSidebar';
import { GitLogToolbar } from './GitLogToolbar';

const SIDEBAR_MIN_PX = 160;
const MAIN_MIN_PX = 300;
const DETAIL_MIN_PX = 300;

export interface GitLogPanelProps {
  projectId: ProjectId;
  commands: ProjectCommands;
  workspaceKey: WorkspaceKey;
  connectionContext: ConnectionContext | null;
  checkoutPath: string | null;
}

/**
 * Bottom Git log panel (registered as a fixed bottom panel in `app/panels/registry.ts`).
 * Mounted only while the active project's bottom slot is owned by `git-log`: closing the
 * panel unmounts it, reopening reloads from the current workspace.
 */
export default function GitLogPanel(props: GitLogPanelProps) {
  const { projectId } = props;
  const closePanel = useBottomPanelStore((s) => s.closePanel);
  const {
    aheadBehind,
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
    clearFilters,
    hasActiveFilters,
    listResetKey,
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
    handleSelectRef,
    handleSelectHead,
    handleRefresh,
    commitMenu,
    branchMenu,
    toggleFilesCollapsed,
    toggleSidebar,
    openPaths,
  } = useGitLogPanelData(props);

  const { openMenu } = commitMenu;
  const handleCommitContextMenu = useCallback(
    (position: { x: number; y: number }, commit: CommitEntry) => openMenu(commit, position),
    [openMenu],
  );

  return (
    <div className="shrink-0 mx-11 px-px pb-0.5" data-testid="git-log-panel">
      <Island
        className="relative"
        data-testid="git-log-island"
        style={{ height: panelResize.size }}
      >
        <GitLogPanelDragHandle
          active={panelResize.dragging}
          onMouseDown={panelResize.startResize}
        />

        <div ref={panelRef} tabIndex={-1} className="flex h-full min-h-0 flex-col outline-none">
          <GitLogPanelHeader onClose={() => closePanel(projectId, 'git-log')} />

          <div className="flex min-h-0 flex-1">
            <GitLogActivityRail onToggleSidebar={toggleSidebar} />
            {/* Panel-internal split uses the project's standard Resizable (react-resizable-panels):
                built-in pointer hit-area/cursor handling + persisted layout via usePersistedSplit. */}
            <ResizablePanelGroup
              orientation="horizontal"
              id="neeko-git-log-split"
              className="min-h-0 min-w-0 flex-1"
              defaultLayout={layout.defaultLayout}
              onLayoutChanged={layout.onLayoutChanged}
            >
              <ResizablePanel
                id={SIDEBAR_PANEL_ID}
                defaultSize="18%"
                minSize={SIDEBAR_MIN_PX}
                maxSize="40%"
                collapsible
                collapsedSize={0}
                panelRef={sidebarPanelRef}
                className="min-w-0"
              >
                <div className="h-full min-h-0">
                  <GitLogRefSidebar
                    tree={refTree.tree}
                    loading={refTree.loading}
                    error={refTree.error}
                    revision={branchFilter.kind === 'ref' ? branchFilter.name : null}
                    headSelected={branchFilter.kind === 'head'}
                    aheadBehind={aheadBehind}
                    onSelectRef={handleSelectRef}
                    onSelectHead={handleSelectHead}
                    onBranchContextMenu={branchMenu.openMenu}
                  />
                </div>
              </ResizablePanel>
              <ResizableHandle
                id="git-log-sidebar-handle"
                aria-label="Resize ref sidebar"
                className="bg-border/70 hover:bg-accent-blue"
              />
              <ResizablePanel id={MAIN_PANEL_ID} minSize={MAIN_MIN_PX} className="min-w-0">
                <div className="flex h-full min-h-0 flex-col">
                  <GitLogToolbar
                    searchInput={searchInput}
                    onSearchInputChange={setSearchInput}
                    searchInputRef={searchInputRef}
                    tree={refTree.tree}
                    branchFilter={branchFilter}
                    onBranchFilterChange={setBranchFilter}
                    aheadBehind={aheadBehind}
                    author={author}
                    authors={filterOptions.authors}
                    currentAuthor={filterOptions.currentAuthor}
                    onAuthorChange={setAuthor}
                    datePreset={datePreset}
                    onDatePresetChange={setDatePreset}
                    path={path}
                    paths={filterOptions.paths}
                    onPathChange={setPath}
                    total={query.total}
                    loading={query.loading}
                    onRefresh={handleRefresh}
                    hasActiveFilters={hasActiveFilters}
                    onClearFilters={clearFilters}
                  />
                  <div className="min-h-0 flex-1">
                    <CommitRowsList
                      commits={query.commits}
                      selectedHash={selectedHash}
                      loading={query.loading}
                      loadingMore={query.loadingMore}
                      hasMore={query.hasMore}
                      error={query.error}
                      hasActiveFilters={hasActiveFilters}
                      focusZone={focusZone}
                      onSelectCommit={handleSelectCommit}
                      onCommitContextMenu={handleCommitContextMenu}
                      onLoadMore={query.loadMore}
                      onRetry={query.refresh}
                      onClearFilters={clearFilters}
                      listResetKey={listResetKey}
                    />
                  </div>
                </div>
              </ResizablePanel>
              <ResizableHandle
                id="git-log-detail-handle"
                aria-label="Resize commit detail"
                className="bg-border/70 hover:bg-accent-blue"
              />
              <ResizablePanel
                id={DETAIL_PANEL_ID}
                defaultSize="30%"
                minSize={DETAIL_MIN_PX}
                maxSize="60%"
                className="min-w-0"
              >
                <CommitDetailPane
                  selectedHash={selectedHash}
                  detail={detail.detail}
                  files={detail.files}
                  loading={detail.loading}
                  error={detail.error}
                  branches={branches}
                  activeFilePath={fileSelection.activeFilePath}
                  selectedPaths={fileSelection.selectedPaths}
                  focusZone={focusZone}
                  expanded={expandedMessage}
                  filesCollapsed={filesCollapsed}
                  onToggleExpanded={setExpandedMessage}
                  onToggleFilesCollapsed={toggleFilesCollapsed}
                  onSelectFile={fileSelection.selectFile}
                  onOpenPaths={openPaths}
                  onRetry={detail.retry}
                />
              </ResizablePanel>
            </ResizablePanelGroup>
          </div>
        </div>
      </Island>
      <CommitContextMenuHost {...commitMenu} />
      <BranchContextMenuHost {...branchMenu} />
    </div>
  );
}
