import { useCallback } from 'react';

import { deleteUnitSessions, moveUnit } from '@/features/live-sessions';
import { useWorktreeRowState } from '@/shared/hooks/useWorktreeRowState';
import { useProjectStore } from '@/shared/store/projectStore';
import { selectActiveCheckoutPath, useWorkspaceStore } from '@/shared/store/workspaceStore';
import { ProjectId, WorkspaceSession } from '@/shared/utils/workspaceRef';

import {
  removeWorktree,
  deleteBranch,
  renameWorktree,
  isWorktreeDirty,
} from '../../git/api/gitApi';

/**
 * WorktreeList 的**域动作层**：删除 / 改名的**本地事务语义**（组件 300 行上限的拆分产物）。
 *
 * 视图交互态（重命名 / 删除 / 确认弹窗的 state + 五个 handler）已收敛到共享的
 * [`useWorktreeRowState`]（与 WSL/SSH 侧栏共用一份）—— 本 hook 只保留**本地特有**的部分：
 *
 * - 删除：先关该单元的 tab 空间、再拆掉它的全部 live sessions（唯一实现：
 *   `features/live-sessions` 的 `deleteUnitSessions`），**然后**才动树 —— 顺序反过来会让
 *   会话条目指向一个已经不存在的路径，且用户再没有入口点回它们；
 * - 改名：先 `git worktree move`（树到位）→ 再让后端把会话改指新地址并连带搬 tab 空间与终端缓存
 *   （`moveUnit`）。会话**不拆**：改名后 agent 继续跑，用户不该为此丢一轮工作；
 * - 删除成功后作废单元槽位 + 当前视图时回落主仓（I1-b）；
 * - 改名成功后作废旧槽位，并把激活态改指**后端铸造的 canonical** 新路径（红线 8/12）。
 *
 * 生命周期收口契约（与本 hook 的实现一一对应）：
 * - 删除成功后：该单元槽位作废（I1-b「未知 ≠ 旧数据」）+ 它是当前视图时激活态回落主仓
 *   （回落由 `useVisibleWorkspaces` 声明成新集合，后端据此重挂主仓，这里不手动刷数据）；
 * - 改名成功后：旧路径槽位作废 + 它是当前视图时激活态改指**后端 canonical** 的新路径
 *   （前端派生串不得直接写激活态 —— 归一只能问后端，红线 8/12）。
 */
export function useWorktreeListActions(
  projectId: ProjectId,
  onRefreshGit: (projectId: ProjectId) => void,
  onShowToast?: (message: string, type?: 'info' | 'error') => void,
) {
  const performRemove = useCallback(
    async (worktreePath: string, branch: string) => {
      try {
        // 先关 tab 空间（`closeAllEditorTabs` 建销 PTY 缓存并清 `editorStore.tabs[key]`，
        // 否则会话删掉后那一排 tab 只是死面板），再让后端结束进程 + 摘条目 + 删持久化行。
        // 两步收在一个 util 里（与远端侧栏共用），本地不另写顺序。
        // 会话拆除失败（含单元里还有团队成员会话的 Conflict）⇒ 直接中止：不删树、
        // 不作废槽位、不动激活态 —— 「会话没了、树还在」比反过来更难收拾。
        const unit = WorkspaceSession.of(projectId, worktreePath ?? null);
        await deleteUnitSessions(unit);
        await removeWorktree(projectId, worktreePath);
        // 该单元从此没有任何生产者，槽位必须作废（I1-b「未知 ≠ 旧数据」）——命令成功后才做，
        // 失败时工作树还在、挂载与数据仍然有效。作废**只发生一次**：
        // - 删的正是当前视图所在单元 ⇒ 由 `clearActiveWorkspace` 单点完成（同时把激活态回落
        //   主仓，`useVisibleWorkspaces` 据此声明新集合（后端 reconcile 重挂主仓），这里不手动刷任何数据）；
        // - 否则该槽位不会被任何其他路径碰到，在此显式作废。
        // 两条路互斥，避免「同一槽作废两次」让 `clearActiveWorkspace` 的单点契约变假。
        if (selectActiveCheckoutPath(useWorkspaceStore.getState(), projectId) === worktreePath) {
          useWorkspaceStore.getState().clearActiveWorkspace(projectId);
        } else {
          useProjectStore.getState().invalidateStatus(unit.key);
        }
        let branchError: string | null = null;
        try {
          await deleteBranch(WorkspaceSession.of(projectId, null), branch, false);
        } catch (e: unknown) {
          branchError = String(e);
        }
        await new Promise((r) => setTimeout(r, 450));
        onRefreshGit(projectId);
        if (branchError) {
          onShowToast?.(`Branch "${branch}" could not be deleted: ${branchError}`, 'error');
        }
      } catch (e: unknown) {
        onShowToast?.(`Failed to remove worktree: ${String(e)}`, 'error');
      }
    },
    [projectId, onRefreshGit, onShowToast],
  );

  const rename = useCallback(
    async (oldPath: string, newName: string) => {
      const newFullPath = oldPath.replace(/[^/\\]+$/, newName);
      const oldUnit = WorkspaceSession.of(projectId, oldPath ?? null);
      try {
        // 顺序不变量：**先让树到位，再搬会话**。反过来会在旧路径上归一 —— 而旧路径马上不存在。
        await renameWorktree(projectId, oldPath, newFullPath);
      } catch (e: unknown) {
        // 树没动：会话、tab 空间、槽位全部原样（改名失败不能是「会话没了、树还在」）。
        onShowToast?.(String(e), 'error');
        return;
      }

      // 树已经改名成功 —— 从这里开始的失败**不得**吞掉后续收尾：
      // 列表必须刷新（工作树行换了名字），旧身份也必頂作废（它已经不存在）。
      try {
        // 会话跟着搬到新地址（后端改指 + 前端搬 tab 空间与终端缓存）：改名不是销毁，
        // agent 还在跑。失败时它已经按删除口径收口并把错误上抛。
        const next = await moveUnit(oldUnit, newFullPath);
        // 旧路径的单元身份从此不存在：后端已释放其挂载，前端槽位同步作废（同一身份时跳过，
        // 否则会把刚搬过来的那份数据也丢掉）。
        if (next.key !== oldUnit.key) {
          useProjectStore.getState().invalidateStatus(oldUnit.key);
        }
        // 激活态必须是后端 canonical 形态（workspaceStore 的不变量，红线 8/12）：
        // `newFullPath` 只是前端正则派生的字符串，符号链接根上与 `git worktree list`
        // 回传形态不同形 —— 直接写进去会让存活校验误判「单元消失」并回落主仓。
        if (selectActiveCheckoutPath(useWorkspaceStore.getState(), projectId) === oldPath) {
          useWorkspaceStore.getState().setActiveWorkspace(projectId, next.worktreePath, undefined);
        }
      } catch (e: unknown) {
        // 迁移失败（会话已由 util 拆掉）：旧身份已不存在 ⇒ 槽位作废 + 激活态回落主仓
        // （不猜一个 canonical —— 归一只能问后端，而那次调用已经失败了）。
        useProjectStore.getState().invalidateStatus(oldUnit.key);
        if (selectActiveCheckoutPath(useWorkspaceStore.getState(), projectId) === oldPath) {
          useWorkspaceStore.getState().clearActiveWorkspace(projectId);
        }
        onShowToast?.(`Renamed, but its sessions could not be moved: ${String(e)}`, 'error');
      } finally {
        onRefreshGit(projectId);
      }
    },
    [projectId, onRefreshGit, onShowToast],
  );

  const checkDirty = useCallback((path: string) => isWorktreeDirty(projectId, path), [projectId]);

  const rowState = useWorktreeRowState(rename, performRemove, checkDirty);

  return rowState;
}
