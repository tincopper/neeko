import { useCallback, useMemo } from 'react';

import { deleteUnitSessions, moveUnit } from '@/features/live-sessions';
import { WorkspaceSession, type ProjectId } from '@/shared/utils/workspaceRef';

import { isWorktreeDirty, removeWorktree, renameWorktree } from '../../git/api/gitApi';

/**
 * SSH / WSL 卡片上 linked worktree 行的命令面（改名 / 删除 / 脏检查）。
 *
 * 抽出的理由与「UI 组件 300 行上限」同源：卡片只负责渲染与视图态，跨语言命令调用一律
 * 收拢到 feature hook（`src/AGENTS.md`：Tauri 数据交互统一走 hooks / state，不在 UI 渲染层
 * 裸 invoke）。此前这几条命令与卡片渲染混在同一个文件里，卡片因此越过 300 行红线。
 *
 * **与本地侧栏的差别**（不要照抄 `useWorktreeListActions` 的收口）：远端单元没有 push
 * 生产者、也没有本地的槽位作废，因此这里不做「槽位作废」，删除/改名后由调用方的
 * `onRefresh` 重拉列表收敛。
 *
 * **两侧栏共有的一条**：删除先把该单元的会话拆掉（`deleteUnitSessions`：关 tab 空间 →
 * 后端结束进程 + 摘条目），**再**动树 —— 顺序只在那个 util 里，两条侧栏不得各写一遍。
 * 改名反过来：**树先到位**（`git worktree move`）→ 再把会话搬到新地址（`moveUnit`：
 * 后端改指 + 团队注册地址一并改指 + 前端搬 tab 空间与终端缓存）。会话不拆：agent 还在跑。
 * 拆除 / 迁移失败就不再动树，与本地侧栏同一判据。
 */
export function useConnectionWorktreeActions(projectId: ProjectId, logTag: string) {
  const rename = useCallback(
    async (oldPath: string, newName: string) => {
      try {
        const newFullPath = oldPath.replace(/[^/\\]+$/, newName);
        // 顺序不变量：**先让树到位，再搬会话**（反向会在即将不存在的旧路径上归一）。
        // 远端没有本地槽位作废，父级 refresh 会收敛（与删除同一口径）。
        await renameWorktree(projectId, oldPath, newFullPath);
        await moveUnit(WorkspaceSession.of(projectId, oldPath ?? null), newFullPath);
      } catch (e: unknown) {
        console.error(`${logTag} Failed to rename worktree:`, e);
      }
    },
    [projectId, logTag],
  );

  const remove = useCallback(
    async (wtPath: string) => {
      try {
        // 先拆会话（含关掉该单元的 tab 空间），再删树。失败即中止：树还在、会话也还在，
        // 用户还有机会去团队面板处理掉那条成员会话后重试。
        await deleteUnitSessions(WorkspaceSession.of(projectId, wtPath));
        await removeWorktree(projectId, wtPath);
      } catch (e: unknown) {
        console.error(`${logTag} Failed to remove worktree:`, e);
      }
    },
    [projectId, logTag],
  );

  const checkDirty = useCallback(
    (worktreePath: string): Promise<boolean> => {
      return isWorktreeDirty(projectId, worktreePath).catch(() => false);
    },
    [projectId],
  );

  // 稳定引用：消费方（ConnectionWorktreeList 的 effect 依赖）不应因每次渲染换新函数而重跑
  return useMemo(() => ({ rename, remove, checkDirty }), [rename, remove, checkDirty]);
}
