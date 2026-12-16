import { useCallback, useMemo } from 'react';

import { createWorktree } from '@/features/git/api/gitApi';
import { notify } from '@/shared/store/notificationStore';
import type { GitBranchRef } from '@/shared/types';
import type { ProjectCommands } from '@/shared/types/activeProject';
import { branchRefLabel } from '@/shared/utils';
import type { ProjectId } from '@/shared/utils/workspaceRef';

export interface UseBranchMenuActionsOptions {
  commands: ProjectCommands | null;
  projectId: ProjectId | null;
  /** 写成功后刷新（git info + 分支列表随之更新）。 */
  onRefresh: () => void | Promise<void>;
  /** 仅 Git 面板宿主注入（console run + 凭据流）；状态栏不注入 ⇒ Pull/Push 禁用。 */
  onPullCurrent?: () => void;
  onPushBranch?: (branch: GitBranchRef) => void;
}

/** 对话框提交面 + 直接执行面（merge/rebase），由 `BranchActionDialogs` 消费。 */
export interface BranchMenuActionHandlers {
  submitNewBranchFrom: (branch: GitBranchRef, name: string) => Promise<boolean>;
  submitRename: (branch: GitBranchRef, newName: string) => Promise<boolean>;
  submitDelete: (branch: GitBranchRef, force: boolean) => Promise<'ok' | 'unmerged' | 'error'>;
  submitCheckoutInNewWorktree: (branch: GitBranchRef, path: string) => Promise<boolean>;
  onMergeBranch: (branch: GitBranchRef) => void;
  onRebaseBranch: (branch: GitBranchRef) => void;
}

export interface BranchMenuController extends BranchMenuActionHandlers {
  onPullCurrent?: () => void;
  onPushBranch?: (branch: GitBranchRef) => void;
}

function localBranchName(branch: GitBranchRef): string {
  return branch.kind === 'local' ? branch.name : branchRefLabel(branch);
}

/**
 * 分支右键菜单写操作编排（两宿主共用，仿 `useCommitContextMenu.runWrite`）。
 *
 * `commands === null` 时返回 `null`：宿主据此不传 handlers，
 * 面板降级为仅 Check Out / Copy 可用。push/pull 不在此执行——其 console/凭据
 * 基建只在 Git 面板宿主存在，经 options 透传为 controller 字段。
 */
export function useBranchMenuActions(
  options: UseBranchMenuActionsOptions,
): BranchMenuController | null {
  const { commands, projectId, onRefresh, onPullCurrent, onPushBranch } = options;

  const runWrite = useCallback(
    async (action: () => Promise<void>): Promise<boolean> => {
      try {
        await action();
        await onRefresh();
        return true;
      } catch (err) {
        notify(String(err), 'error');
        return false;
      }
    },
    [onRefresh],
  );

  const submitNewBranchFrom = useCallback(
    async (branch: GitBranchRef, name: string): Promise<boolean> => {
      if (!commands) return false;
      const trimmed = name.trim();
      if (!trimmed) return false;
      return runWrite(() => commands.createBranch(trimmed, branchRefLabel(branch)));
    },
    [commands, runWrite],
  );

  const submitRename = useCallback(
    async (branch: GitBranchRef, newName: string): Promise<boolean> => {
      if (!commands) return false;
      const trimmed = newName.trim();
      if (!trimmed) return false;
      return runWrite(() => commands.renameBranch(localBranchName(branch), trimmed));
    },
    [commands, runWrite],
  );

  const submitDelete = useCallback(
    async (branch: GitBranchRef, force: boolean): Promise<'ok' | 'unmerged' | 'error'> => {
      if (!commands) return 'error';
      try {
        await commands.deleteBranch(localBranchName(branch), force);
        await onRefresh();
        return 'ok';
      } catch (err) {
        // 未合并是预期分支（对话框阶段二强制删除），不是错误：不 notify。
        if (!force && String(err).includes('not fully merged')) return 'unmerged';
        notify(String(err), 'error');
        return 'error';
      }
    },
    [commands, onRefresh],
  );

  const submitCheckoutInNewWorktree = useCallback(
    async (branch: GitBranchRef, path: string): Promise<boolean> => {
      const trimmed = path.trim();
      if (!trimmed || !projectId) return false;
      return runWrite(() => createWorktree(projectId, trimmed, localBranchName(branch), false));
    },
    [projectId, runWrite],
  );

  const onMergeBranch = useCallback(
    (branch: GitBranchRef) => {
      if (!commands) return;
      void runWrite(() => commands.mergeBranch(branchRefLabel(branch)));
    },
    [commands, runWrite],
  );

  const onRebaseBranch = useCallback(
    (branch: GitBranchRef) => {
      if (!commands) return;
      void runWrite(() => commands.rebaseBranch(branchRefLabel(branch)));
    },
    [commands, runWrite],
  );

  return useMemo<BranchMenuController | null>(() => {
    if (!commands) return null;
    return {
      submitNewBranchFrom,
      submitRename,
      submitDelete,
      submitCheckoutInNewWorktree,
      onMergeBranch,
      onRebaseBranch,
      onPullCurrent,
      onPushBranch,
    };
  }, [
    commands,
    submitNewBranchFrom,
    submitRename,
    submitDelete,
    submitCheckoutInNewWorktree,
    onMergeBranch,
    onRebaseBranch,
    onPullCurrent,
    onPushBranch,
  ]);
}
