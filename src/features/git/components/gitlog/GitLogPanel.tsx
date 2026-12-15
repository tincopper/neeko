import React, { useCallback, useMemo } from 'react';

import type { CommitEntry, CommitDetail, CommitFileChange } from '@/features/git/types';
import { cn } from '@/lib/utils';
import type { ProjectCommands } from '@/shared/types/activeProject';
import { WorkspaceSession, type WorkspaceKey } from '@/shared/utils/workspaceRef';

import { useCommitContextMenu } from '../../hooks/useCommitContextMenu';
import { CommitContextMenuHost } from '../commit-menu/CommitContextMenuHost';

import CommitList from './CommitList';
import LogToolbar from './LogToolbar';

interface GitLogPanelProps {
  commits: CommitEntry[];
  loading: boolean;
  hasMore: boolean;
  loadMore: () => void;
  loadingMore: boolean;
  refresh: () => void;
  commands: ProjectCommands;
  /** 当前项目 / 检出路径（构造 WorkspaceSession 供上下文菜单动作寻址）。 */
  projectId: string;
  checkoutPath: string | null;
  selectedHash: string | null;
  selectedExpanded: boolean;
  searchQuery: string;
  combined: boolean;
  detail: CommitDetail | null;
  files: CommitFileChange[];
  detailLoading: boolean;
  detailError: string | null;
  onSelectCommit: (hash: string) => void;
  onOpenDiff: (filePath: string) => void;
  onPinFile: (filePath: string) => void;
  onSearchChange: (query: string) => void;
  onRefresh: () => void;
  onToggleCombined: (combined: boolean) => void;
  /** Optional: index of file focused via j/k shortcuts */
  focusedFileIndex?: number;
  /** 本列表渲染的 Workspace key（滚动记忆按工作区隔离）。 */
  workspaceKey: WorkspaceKey;
}

const GitLogPanel: React.FC<GitLogPanelProps> = ({
  commits,
  loading,
  hasMore,
  loadMore,
  loadingMore,
  commands,
  projectId,
  checkoutPath,
  selectedHash,
  selectedExpanded,
  searchQuery,
  combined,
  detail,
  files,
  detailLoading,
  detailError,
  onSelectCommit,
  onOpenDiff,
  onPinFile,
  onSearchChange,
  onRefresh,
  onToggleCombined,
  focusedFileIndex,
  workspaceKey,
}) => {
  const workspace = useMemo(
    () => WorkspaceSession.of(projectId, checkoutPath),
    [projectId, checkoutPath],
  );
  const commitMenu = useCommitContextMenu({
    commands,
    workspace,
    commits,
    onRefresh,
    onSelectCommit,
  });
  const { openMenu } = commitMenu;
  const handleCommitContextMenu = useCallback(
    (position: { x: number; y: number }, commit: CommitEntry) => openMenu(commit, position),
    [openMenu],
  );

  return (
    <div className="flex flex-col h-full p-1.5 gap-1">
      <div className="flex items-center gap-1.5 shrink-0">
        <LogToolbar
          searchQuery={searchQuery}
          onSearchChange={onSearchChange}
          onRefresh={onRefresh}
          loading={loading}
        />
        <div
          className="flex items-center shrink-0 rounded-md border border-border/30 bg-bg-tertiary/40 p-0.5"
          role="group"
          aria-label="Diff view mode"
        >
          <button
            type="button"
            className={cn(
              'px-1.5 py-0.5 rounded text-[calc(var(--font-size)-2px)] font-medium transition-colors duration-150',
              !combined
                ? 'bg-accent-blue/15 text-accent-blue'
                : 'text-text-muted hover:text-text-secondary',
            )}
            onClick={() => onToggleCombined(false)}
            title="Single-file diff"
          >
            Single
          </button>
          <button
            type="button"
            className={cn(
              'px-1.5 py-0.5 rounded text-[calc(var(--font-size)-2px)] font-medium transition-colors duration-150',
              combined
                ? 'bg-accent-blue/15 text-accent-blue'
                : 'text-text-muted hover:text-text-secondary',
            )}
            onClick={() => onToggleCombined(true)}
            title="Combined multi-file diff"
          >
            All
          </button>
        </div>
      </div>

      <div className="flex-1 min-h-0 rounded-md overflow-hidden">
        <CommitList
          workspaceKey={workspaceKey}
          commits={commits}
          selectedHash={selectedHash}
          selectedExpanded={selectedExpanded}
          detail={detail}
          files={files}
          detailLoading={detailLoading}
          detailError={detailError}
          onSelectCommit={onSelectCommit}
          onCommitContextMenu={handleCommitContextMenu}
          onOpenDiff={onOpenDiff}
          onPinFile={onPinFile}
          loading={loading}
          hasMore={hasMore}
          onLoadMore={loadMore}
          loadingMore={loadingMore}
          searchQuery={searchQuery}
          focusedFileIndex={focusedFileIndex}
          onClearSearch={() => onSearchChange('')}
        />
      </div>
      <CommitContextMenuHost {...commitMenu} />
    </div>
  );
};

export default React.memo(GitLogPanel);
