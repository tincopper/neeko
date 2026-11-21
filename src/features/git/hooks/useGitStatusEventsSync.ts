import { listen } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { useEffect } from 'react';

import { GIT_CHANGED_EVENT, GIT_STATUS_SNAPSHOT_EVENT } from '@/shared/events';
import { useGitStore } from '@/shared/store/gitStore';
import { useProjectStore, selectStatus } from '@/shared/store/projectStore';
import { activeWorkspaceKeyOf, fallbackToMainIfWorkspaceGone } from '@/shared/store/workspaceStore';
import type { GitChangedEvent, GitStatusSnapshot } from '@/shared/types';
import { safeUnlisten } from '@/shared/utils/safeUnlisten';
import { WorkspaceSession } from '@/shared/utils/workspaceRef';

import { getGitBranchInfo } from '../api/gitApi';
import { createDebouncedStatusRefresh, refreshWorkspaceStatus } from '../utils/gitStatus';

/** 拉取某单元的分支清单 / 工作树清单（status 快照不携带这些）。
 *  ahead/behind 不再从这里取 —— 它由权威快照 `git-status-snapshot` 单通道携带（见下方 handler）。 */
function refreshUnitBranchInfo(workspaceKey: string): void {
  const { projectId, worktreePath } = WorkspaceSession.fromKeyOrId(workspaceKey);
  const store = useProjectStore.getState();
  const project = store.projects.find((p) => p.id === projectId);
  if (!project || project.git_info === null) return;

  getGitBranchInfo(WorkspaceSession.of(projectId, worktreePath))
    .then((branchInfo) => {
      // branches / worktrees 是 per-project（同一仓库共享 refs 与 worktree 清单）；
      // 当前分支不再从这里写 —— 它是 per 单元 的事实，唯一写者是 applyStatus
      // （主仓单元投影到项目卡片，worktree 单元留在各自槽位）。
      useProjectStore.setState((state) => ({
        projects: state.projects.map((p) =>
          p.id === projectId && p.git_info
            ? {
                ...p,
                git_info: {
                  ...p.git_info,
                  branches: branchInfo.branches,
                  worktrees: branchInfo.worktrees,
                },
              }
            : p,
        ),
      }));
      // 清单到手后做一次「当前单元是否还在清单里」的收口（C4 起这里是**唯一**的自动触发者）。
      //
      // 为什么必须落在这：删掉 render-time 回落 effect 后，`useRefreshGitInfo` 的回落跑不到 ——
      // 它位于 `Promise.all([refreshGitInfo, refreshWorkspaceStatus])` 之后，而这两个命令都
      // 按**当前单元**寻址；单元已被删时它们必然 reject（`assert_git_repo` 失败）⇒ 回落永不执行。
      // 触发本函数的 `git-changed` 通常带的是**共享 gitdir 的活单元**的 key，因此它反而能成功拿到
      // 「已不含被删 worktree」的新清单 —— 这正是判死需要的那个事实。
      fallbackToMainIfWorkspaceGone(
        projectId,
        branchInfo.worktrees.map((wt) => wt.path),
      );
    })
    .catch((e) => console.error('[git] get_git_branch_info failed:', e));
}

/**
 * 同步 git 状态事件流。协议要点（身份补全后）：
 * - `git-status-snapshot`：按 `workspace_key` **定址**写入该单元的槽位，version gate 在
 *   `applyStatus` 内按单元判定。**不存在**「worktree 激活时丢弃主仓快照」这类守卫 ——
 *   主仓快照写主仓槽天经地义，视图渲染哪个槽由「当前单元」决定。ahead/behind 与
 *   entries/branch **同属这份快照**，由同一生产者同批产出 —— 这是 ahead/behind 的
 *   唯一权威通道（不再各自触发独立的 `getAheadBehind` pull）。
 * - `git-changed`：载荷带 `workspace_key`，因此刷新目标由事件本身决定，不再从全局镜像猜。
 * - 窗口聚焦：平台 watcher 有丢事件缺陷（inotify 溢出 / FSEvents 延迟聚合），聚焦时对
 *   **当前视图单元** hint 一次（幂等，worker 的查询-比较闸门兜底）。
 */
export function useGitStatusEventsSync() {
  useEffect(() => {
    const debounce = createDebouncedStatusRefresh(500);

    const unlistenChanged = listen<GitChangedEvent>(GIT_CHANGED_EVENT, (event) => {
      const { workspace_key: workspaceKey } = event.payload;
      debounce.schedule(workspaceKey, (key) => {
        void refreshWorkspaceStatus(key);
        refreshUnitBranchInfo(key);
      });
    });

    const unlistenSnapshot = listen<GitStatusSnapshot>(GIT_STATUS_SNAPSHOT_EVENT, (event) => {
      const snap = event.payload;
      const store = useProjectStore.getState();
      const prevBranch = selectStatus(store, snap.workspace_key)?.branch;
      const applied = store.applyStatus(snap);
      // 陈旧快照被 version gate 拒绝时，**整份快照作废**：
      // ahead/behind / truncated 会把徽标打回旧值；拿陈旧分支与当前分支比较
      // 还会排一次多余的分支清单刷新。故所有派生副作用一并收进 `applied`。
      if (applied) {
        useGitStore
          .getState()
          .setAheadBehind(snap.workspace_key, { ahead: snap.ahead, behind: snap.behind });
        useGitStore.getState().setStatusTruncated(snap.workspace_key, snap.truncated);
        // 分支变化 → 该单元的**分支清单**需要重取（ahead/behind 已随快照自身携带，不在此列）
        if (snap.branch && snap.branch !== prevBranch) {
          debounce.schedule(snap.workspace_key, (key) => refreshUnitBranchInfo(key));
        }
      }
    });

    // 窗口聚焦 hint 只在 Tauri 环境可用：`getCurrentWindow` 读 `__TAURI_INTERNALS__`，
    // 纯浏览器（debugBridge 调试路径）没有它 —— 不判守卫会在挂载 effect 里直接抛
    // 「reading 'metadata'」炸掉整棵树（2026-08-30 纯浏览器调试路径的最后一处硬崩）。
    // 判定写法与 commentTranslationCacheSingleton 同款（`in` 判存，window 无此声明）。
    const unlistenFocus =
      typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window
        ? getCurrentWindow().onFocusChanged(({ payload: focused }) => {
            if (!focused) return;
            // 当前视图所在单元 —— 经唯一派生点取（见 workspaceStore.selectActiveWorkspaceKey）
            const key = activeWorkspaceKeyOf();
            if (!key) return;
            debounce.schedule(key, (k) => void refreshWorkspaceStatus(k));
          })
        : Promise.resolve(() => {});

    return () => {
      void unlistenChanged.then((fn) => safeUnlisten(fn)());
      void unlistenSnapshot.then((fn) => safeUnlisten(fn)());
      void unlistenFocus.then((fn) => safeUnlisten(fn)());
      debounce.clear();
    };
  }, []);
}
