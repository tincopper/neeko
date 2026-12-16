import { useCallback } from 'react';

import { BranchStatusBarWidget, useBranchMenuActions } from '@/features/git';
import { useActiveProject } from '@/features/project';
import { useProjectStore } from '@/shared/store/projectStore';
import type { GitBranchRef } from '@/shared/types';

/** 左簇常驻项：分支切换（无 activeProjectId 时隐藏）。 */
export function BranchItem() {
  const activeProjectId = useProjectStore((s) => s.activeProject?.id ?? null);
  const { commands } = useActiveProject();

  const handleStatusBarCheckout = useCallback(
    async (branch: GitBranchRef) => {
      try {
        await commands?.checkoutBranch(branch);
        // Refresh git info after checkout
        if (activeProjectId) {
          await commands?.refreshGitInfo();
        }
      } catch (e) {
        console.error('[StatusBar] Checkout failed:', e);
      }
    },
    [commands, activeProjectId],
  );

  // 状态栏分支菜单：实例化同一份写编排（merge/rebase/rename/delete/new-from/worktree），
  // 但不注入 Pull/Push（无凭据/console 基建）→ 两项在面板内禁用（不摆死按钮）。
  const handleRefreshBranchInfo = useCallback(async () => {
    await commands?.refreshGitInfo();
  }, [commands]);

  const branchMenu = useBranchMenuActions({
    commands,
    projectId: activeProjectId,
    onRefresh: handleRefreshBranchInfo,
  });

  if (!activeProjectId) return null;

  // 不传 `onNewBranch` / `onNewWorktree`：状态栏没有 GitDialog 弹窗宿主，传 `() => {}`
  // 只会让面板底部摆出两个点了没反应的死按钮。不传 ⇒ 那两项整体不渲染。
  return (
    <BranchStatusBarWidget
      onCheckoutBranch={handleStatusBarCheckout}
      menuActions={
        branchMenu
          ? {
              onMergeBranch: branchMenu.onMergeBranch,
              onRebaseBranch: branchMenu.onRebaseBranch,
            }
          : undefined
      }
      handlers={branchMenu ?? undefined}
    />
  );
}
