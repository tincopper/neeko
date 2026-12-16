import React, { useState, useRef, useCallback } from 'react';

import { AnchoredPopover } from '@/shared/components/AnchoredPopover';
import {
  BranchIcon,
  GitBranch,
  ArrowDown,
  ArrowUp,
  FolderGit2,
  CloudDownload,
} from '@/shared/components/icons';
import { RefreshIconButton } from '@/shared/components/RefreshIconButton';
import type { GitBranchRef, GitInfo, AheadBehind } from '@/shared/types';
import type { ProjectId } from '@/shared/utils/workspaceRef';

import { useBranchDisplay } from '../hooks/useBranchDisplay';
import type { BranchMenuActionHandlers } from '../hooks/useBranchMenuActions';

import type { BranchMenuActions } from './branchContextMenuItems';
import BranchSwitcherPanel from './BranchSwitcherPanel';

interface BranchInfoProps {
  gitInfo: GitInfo | null;
  projectId: ProjectId;
  aheadBehind: AheadBehind | null;
  loading: boolean;
  onFetch: () => void;
  onPull: () => void;
  onPush: () => void;
  onRefresh: () => void;
  onNewBranch: () => void;
  onNewWorktree: () => void;
  onCheckoutBranch: (branch: GitBranchRef) => void;
  /** 分支菜单动作面（透传面板）；缺席时仅 Check Out / Copy 可用。 */
  menuActions?: BranchMenuActions;
  /** 分支菜单对话框提交面（透传面板）。 */
  handlers?: BranchMenuActionHandlers;
}

const BranchInfo: React.FC<BranchInfoProps> = ({
  gitInfo,
  projectId,
  aheadBehind,
  loading,
  onFetch,
  onPull,
  onPush,
  onRefresh,
  onNewBranch,
  onNewWorktree,
  onCheckoutBranch,
  menuActions,
  handlers,
}) => {
  const [branchDropdownOpen, setBranchDropdownOpen] = useState(false);
  const branchChipRef = useRef<HTMLSpanElement>(null);

  // 分支行派生规则（displayBranch / availableBranches / aheadBehindMap / 切分支门）
  // 的唯一实现，与 `BranchStatusBarWidget` 共用 —— 见 `useBranchDisplay`。
  const {
    isWorktreeActive,
    currentBranch,
    displayBranch,
    availableBranches,
    aheadBehindMap,
    favoriteBranches,
    toggleFavorite,
    canSwitchBranch,
  } = useBranchDisplay(projectId, gitInfo, aheadBehind);

  const handleToggleBranchDropdown = useCallback(() => {
    if (!canSwitchBranch) return;
    setBranchDropdownOpen((v) => !v);
  }, [canSwitchBranch]);

  const handleCheckout = (branch: GitBranchRef) => {
    onCheckoutBranch(branch);
  };

  const handleClose = () => setBranchDropdownOpen(false);

  return (
    <div className="flex items-center gap-2 px-2.5 py-1.5 bg-bg-tertiary/50 rounded-md">
      <div className="flex items-center gap-1.5 min-w-0 flex-1">
        {gitInfo ? (
          <div
            className="min-w-0"
            role="none"
            // 面板打开后焦点在面板里，Esc 由 `BranchSwitcherPanel` 自己处理；
            // 这里只覆盖「焦点还在 chip 上」的那一瞬。
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                setBranchDropdownOpen(false);
              }
            }}
          >
            {/* Trigger: styled pill badge */}
            <span
              ref={branchChipRef}
              role="button"
              tabIndex={0}
              className={`flex items-center gap-1 text-[var(--font-size)] text-accent-blue font-mono bg-accent-blue/10 border border-accent-blue/20 rounded-full px-2 py-0.5 truncate cursor-pointer transition-colors duration-150 hover:bg-accent-blue/20 hover:border-accent-blue/40 ${
                isWorktreeActive ? 'opacity-70 cursor-default' : ''
              }`}
              title={
                isWorktreeActive ? `Worktree branch: ${displayBranch} (read-only)` : displayBranch
              }
              onClick={handleToggleBranchDropdown}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  handleToggleBranchDropdown();
                }
              }}
            >
              <BranchIcon size={11} />
              {displayBranch}
            </span>

            {/* Panel —— 定位/翻转/夹紧由共享宿主负责（窗口矮时翻到触发器上方）。 */}
            <AnchoredPopover
              anchorRef={branchChipRef}
              open={branchDropdownOpen}
              onClose={handleClose}
              closeLabel="Close branch panel"
            >
              <BranchSwitcherPanel
                branches={availableBranches}
                currentBranch={currentBranch}
                favoriteBranches={favoriteBranches}
                aheadBehind={aheadBehindMap}
                onCheckout={handleCheckout}
                onToggleFavorite={toggleFavorite}
                onNewBranch={() => {
                  setBranchDropdownOpen(false);
                  onNewBranch();
                }}
                onNewWorktree={() => {
                  setBranchDropdownOpen(false);
                  onNewWorktree();
                }}
                menuActions={menuActions}
                handlers={handlers}
                onClose={handleClose}
              />
            </AnchoredPopover>
          </div>
        ) : (
          <span className="text-[var(--font-size)] text-text-muted italic">Not a git repo</span>
        )}

        {aheadBehind && (aheadBehind.ahead > 0 || aheadBehind.behind > 0) && (
          <span className="flex items-center gap-1 text-[calc(var(--font-size)-1px)] text-text-muted ml-0.5">
            {aheadBehind.behind > 0 && (
              <span
                className="flex items-center gap-0.5 text-accent-blue"
                title={`${aheadBehind.behind} commits behind`}
              >
                <ArrowDown size={10} />
                {aheadBehind.behind}
              </span>
            )}
            {aheadBehind.ahead > 0 && (
              <span
                className="flex items-center gap-0.5 text-accent-green"
                title={`${aheadBehind.ahead} commits ahead`}
              >
                <ArrowUp size={10} />
                {aheadBehind.ahead}
              </span>
            )}
          </span>
        )}
      </div>

      <div className="flex items-center gap-0.5 shrink-0 bg-bg-tertiary rounded-md p-0.5">
        <button
          className="p-1 rounded text-text-muted hover:text-accent-blue hover:bg-bg-hover transition-colors duration-100"
          title="Fetch"
          onClick={onFetch}
          disabled={loading}
        >
          <CloudDownload size={13} />
        </button>
        <button
          className="p-1 rounded text-text-muted hover:text-accent-blue hover:bg-bg-hover transition-colors duration-100"
          title="Pull"
          onClick={onPull}
          disabled={loading}
        >
          <ArrowDown size={13} />
        </button>
        <button
          className="p-1 rounded text-text-muted hover:text-accent-blue hover:bg-bg-hover transition-colors duration-100"
          title="Push"
          onClick={onPush}
          disabled={loading}
        >
          <ArrowUp size={13} />
        </button>
      </div>

      <div className="flex items-center gap-0.5 shrink-0 bg-bg-tertiary rounded-md p-0.5">
        <button
          className="p-1 rounded text-text-muted hover:text-accent-blue hover:bg-bg-hover transition-colors duration-100"
          title="New Branch"
          onClick={onNewBranch}
        >
          <GitBranch size={13} />
        </button>
        <button
          className="p-1 rounded text-text-muted hover:text-accent-blue hover:bg-bg-hover transition-colors duration-100"
          title="New Worktree"
          onClick={onNewWorktree}
        >
          <FolderGit2 size={13} />
        </button>
      </div>

      <div className="flex items-center gap-0.5 shrink-0">
        <RefreshIconButton size="sm" label="Refresh" onRefresh={onRefresh} refreshing={loading} />
      </div>
    </div>
  );
};

export default React.memo(BranchInfo);
