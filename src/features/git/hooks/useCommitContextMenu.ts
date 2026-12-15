import { useCallback, useMemo, useState } from 'react';

import { insertToSessionAgent } from '@/features/agent-chat/api/insertToSessionAgent';
import type { CommitEntry, ResetMode } from '@/features/git/types';
import type { ContextMenuItem } from '@/shared/components/ContextMenu';
import { useCopyToClipboard } from '@/shared/hooks/useCopyToClipboard';
import { notify } from '@/shared/store/notificationStore';
import type { ProjectCommands } from '@/shared/types/activeProject';
import type { WorkspaceSession } from '@/shared/utils/workspaceRef';

import {
  buildCommitContextMenuItems,
  findChildCommit,
  type CommitContextMenuActions,
} from '../components/commit-menu/commitContextMenuItems';
import { formatCommitForAgent } from '../components/commit-menu/formatCommitForAgent';
import type { CommitActionDialogState, CommitMenuAnchor } from '../components/commit-menu/types';

import { useHeadHash } from './useHeadHash';

export type { CommitActionDialogState, CommitMenuAnchor } from '../components/commit-menu/types';

export interface UseCommitContextMenuOptions {
  commands: ProjectCommands;
  /** Workspace address for "Add to Agent Context" delivery (composer → CLI terminal). */
  workspace: WorkspaceSession;
  /** Currently loaded commits (parent/child reachability). */
  commits: CommitEntry[];
  /** Refresh after a successful write (list + ref tree / git info). */
  onRefresh: () => void | Promise<void>;
  /** Parent/child navigation target selection. */
  onSelectCommit: (hash: string) => void;
}

export interface CommitContextMenuController {
  menu: CommitMenuAnchor | null;
  items: ContextMenuItem[];
  openMenu: (commit: CommitEntry, position: { x: number; y: number }) => void;
  closeMenu: () => void;
  dialog: CommitActionDialogState | null;
  closeDialog: () => void;
  submitNewBranch: (name: string) => Promise<boolean>;
  submitNewTag: (name: string, message: string) => Promise<boolean>;
  submitReset: (mode: ResetMode) => Promise<boolean>;
}

/**
 * Shared commit context-menu orchestration (bottom Git log panel + History tab).
 *
 * Owns menu/dialog state, maps menu actions to `ProjectCommands`, refreshes the
 * list + HEAD hash after successful writes and reports failures through the app
 * notification store (`notify`). No DOM/rendering — the host renders
 * `<CommitContextMenuHost {...controller} />`.
 */
export function useCommitContextMenu({
  commands,
  workspace,
  commits,
  onRefresh,
  onSelectCommit,
}: UseCommitContextMenuOptions): CommitContextMenuController {
  const [menu, setMenu] = useState<CommitMenuAnchor | null>(null);
  const [dialog, setDialog] = useState<CommitActionDialogState | null>(null);
  const { headHash, refresh: refreshHeadHash } = useHeadHash(commands, commits);
  const copyToClipboard = useCopyToClipboard();

  const openMenu = useCallback((commit: CommitEntry, position: { x: number; y: number }) => {
    setMenu({ commit, position });
  }, []);
  const closeMenu = useCallback(() => setMenu(null), []);
  const closeDialog = useCallback(() => setDialog(null), []);

  const runWrite = useCallback(
    async (action: () => Promise<void>): Promise<boolean> => {
      try {
        await action();
        await onRefresh();
        refreshHeadHash();
        return true;
      } catch (err) {
        notify(String(err), 'error');
        return false;
      }
    },
    [onRefresh, refreshHeadHash],
  );

  const handleCopyRevision = useCallback(
    (commit: CommitEntry) => {
      void copyToClipboard(commit.hash, 'commit hash');
    },
    [copyToClipboard],
  );

  const handleAddToAgentContext = useCallback(
    (commit: CommitEntry) => {
      const text = formatCommitForAgent(commit);
      const result = insertToSessionAgent(workspace, text);
      if (result.ok) {
        notify(`Added commit ${commit.short_hash} to agent input`, 'info');
        return;
      }
      // 无 agent 目标（未开 composer / Agent CLI 终端）→ 剪贴板兜底 + 通知，
      // 与 `useInsertPromptToWorkspace` 的落地判据一致（判「落地了吗」而非「函数存在吗」）。
      void copyToClipboard(text, 'commit context').then((ok) => {
        if (ok) notify('Copied commit context to clipboard', 'info');
      });
    },
    [workspace, copyToClipboard],
  );

  const handleCherryPick = useCallback(
    (commit: CommitEntry) => {
      void runWrite(() => commands.cherryPick(commit.hash));
    },
    [commands, runWrite],
  );

  const handleCheckoutRevision = useCallback(
    (commit: CommitEntry) => {
      void runWrite(() => commands.checkoutDetached(commit.hash));
    },
    [commands, runWrite],
  );

  const handleRevert = useCallback(
    (commit: CommitEntry) => {
      void runWrite(() => commands.revert(commit.hash));
    },
    [commands, runWrite],
  );

  const handleUndoCommit = useCallback(() => {
    void runWrite(() => commands.undoCommit());
  }, [commands, runWrite]);

  const handleReset = useCallback((commit: CommitEntry) => {
    setDialog({ kind: 'reset', commit });
  }, []);

  const handleNewBranch = useCallback((commit: CommitEntry) => {
    setDialog({ kind: 'new-branch', commit });
  }, []);

  const handleNewTag = useCallback((commit: CommitEntry) => {
    setDialog({ kind: 'new-tag', commit });
  }, []);

  const handleGoToParent = useCallback(
    (commit: CommitEntry) => {
      const parent = commit.parents[0];
      if (parent) onSelectCommit(parent);
    },
    [onSelectCommit],
  );

  const handleGoToChild = useCallback(
    (commit: CommitEntry) => {
      const child = findChildCommit(commit, commits);
      if (child) onSelectCommit(child.hash);
    },
    [commits, onSelectCommit],
  );

  const actions = useMemo<CommitContextMenuActions>(
    () => ({
      onCopyRevision: handleCopyRevision,
      onAddToAgentContext: handleAddToAgentContext,
      onCherryPick: handleCherryPick,
      onCheckoutRevision: handleCheckoutRevision,
      onReset: handleReset,
      onRevert: handleRevert,
      onUndoCommit: handleUndoCommit,
      onNewBranch: handleNewBranch,
      onNewTag: handleNewTag,
      onGoToChild: handleGoToChild,
      onGoToParent: handleGoToParent,
    }),
    [
      handleCopyRevision,
      handleAddToAgentContext,
      handleCherryPick,
      handleCheckoutRevision,
      handleReset,
      handleRevert,
      handleUndoCommit,
      handleNewBranch,
      handleNewTag,
      handleGoToChild,
      handleGoToParent,
    ],
  );

  const items = useMemo<ContextMenuItem[]>(() => {
    if (!menu) return [];
    return buildCommitContextMenuItems({ commit: menu.commit, headHash, commits, actions });
  }, [menu, headHash, commits, actions]);

  const submitNewBranch = useCallback(
    async (name: string): Promise<boolean> => {
      if (dialog?.kind !== 'new-branch') return false;
      const trimmed = name.trim();
      if (!trimmed) return false;
      const ok = await runWrite(() => commands.createBranch(trimmed, dialog.commit.hash));
      if (ok) setDialog(null);
      return ok;
    },
    [dialog, commands, runWrite],
  );

  const submitNewTag = useCallback(
    async (name: string, message: string): Promise<boolean> => {
      if (dialog?.kind !== 'new-tag') return false;
      const trimmed = name.trim();
      if (!trimmed) return false;
      const ok = await runWrite(() => commands.createTag(trimmed, message, dialog.commit.hash));
      if (ok) setDialog(null);
      return ok;
    },
    [dialog, commands, runWrite],
  );

  const submitReset = useCallback(
    async (mode: ResetMode): Promise<boolean> => {
      if (dialog?.kind !== 'reset') return false;
      const ok = await runWrite(() => commands.resetToCommit(dialog.commit.hash, mode));
      if (ok) setDialog(null);
      return ok;
    },
    [dialog, commands, runWrite],
  );

  return {
    menu,
    items,
    openMenu,
    closeMenu,
    dialog,
    closeDialog,
    submitNewBranch,
    submitNewTag,
    submitReset,
  };
}
