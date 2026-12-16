import { useCallback, useMemo, useState } from 'react';

import type { ContextMenuItem } from '@/shared/components/ContextMenu';
import { useCopyToClipboard } from '@/shared/hooks/useCopyToClipboard';
import { notify } from '@/shared/store/notificationStore';
import type { GitBranchRef } from '@/shared/types';
import type { ProjectCommands } from '@/shared/types/activeProject';
import type { ProjectId } from '@/shared/utils/workspaceRef';

import type { BranchActionDialogState } from '../components/BranchActionDialogs';
import {
  buildBranchContextMenuItems,
  buildEffectiveBranchMenuActions,
  type BranchDialogKind,
  type BranchMenuActions,
} from '../components/branchContextMenuItems';

import { useBranchMenuActions, type BranchMenuActionHandlers } from './useBranchMenuActions';

export type { BranchActionDialogState } from '../components/BranchActionDialogs';

export interface BranchMenuAnchor {
  branch: GitBranchRef;
  position: { x: number; y: number };
}

export interface UseBranchContextMenuOptions {
  commands: ProjectCommands | null;
  projectId: ProjectId | null;
  /** 当前 checkout 的 local 分支名（为空 = detached HEAD）。 */
  currentBranch: string;
  /** 写成功后刷新（Git Log 宿主为 handleRefresh：refTree + commits）。 */
  onRefresh: () => void | Promise<void>;
}

export interface BranchContextMenuController {
  menu: BranchMenuAnchor | null;
  items: ContextMenuItem[];
  openMenu: (branch: GitBranchRef, position: { x: number; y: number }) => void;
  closeMenu: () => void;
  dialog: BranchActionDialogState | null;
  closeDialog: () => void;
  handlers: BranchMenuActionHandlers | null;
}

/**
 * Git Log ref-tree 分支行的右键菜单控制器（仿 `useCommitContextMenu`）。
 *
 * 写编排复用 `useBranchMenuActions`（不注入 push/pull ⇒ 该宿主 Pull/Push
 * 禁用——无凭据/console 基建）；Checkout 直调 `commands.checkoutBranch`。
 * `commands === null` 时 handlers 为 null 且 Checkout 一并禁用，只剩 Copy。
 */
export function useBranchContextMenu({
  commands,
  projectId,
  currentBranch,
  onRefresh,
}: UseBranchContextMenuOptions): BranchContextMenuController {
  const [menu, setMenu] = useState<BranchMenuAnchor | null>(null);
  const [dialog, setDialog] = useState<BranchActionDialogState | null>(null);
  const copyToClipboard = useCopyToClipboard();

  const handlers = useBranchMenuActions({ commands, projectId, onRefresh });

  const openMenu = useCallback((branch: GitBranchRef, position: { x: number; y: number }) => {
    setMenu({ branch, position });
  }, []);
  const closeMenu = useCallback(() => setMenu(null), []);
  const closeDialog = useCallback(() => setDialog(null), []);

  const openDialog = useCallback((kind: BranchDialogKind, branch: GitBranchRef) => {
    setDialog({ kind, branch } as BranchActionDialogState);
    setMenu(null);
  }, []);

  const handleCheckout = useCallback(
    (branch: GitBranchRef) => {
      if (!commands) return;
      void (async () => {
        try {
          await commands.checkoutBranch(branch);
          await onRefresh();
        } catch (err) {
          notify(String(err), 'error');
        }
      })();
    },
    [commands, onRefresh],
  );

  const effectiveActions = useMemo<BranchMenuActions>(
    () =>
      buildEffectiveBranchMenuActions({
        hasHandlers: handlers !== null,
        handlersMerge: handlers?.onMergeBranch,
        handlersRebase: handlers?.onRebaseBranch,
        openDialog,
      }),
    [handlers, openDialog],
  );

  const items = useMemo<ContextMenuItem[]>(() => {
    if (!menu) return [];
    return buildBranchContextMenuItems({
      branch: menu.branch,
      currentBranch,
      onCheckout: commands ? handleCheckout : undefined,
      onClose: closeMenu,
      onCopyName: (name) => void copyToClipboard(name, 'branch name'),
      actions: effectiveActions,
    });
  }, [menu, currentBranch, commands, handleCheckout, closeMenu, copyToClipboard, effectiveActions]);

  return { menu, items, openMenu, closeMenu, dialog, closeDialog, handlers };
}
