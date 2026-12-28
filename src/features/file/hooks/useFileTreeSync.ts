import { useCallback, useEffect, useMemo, useRef } from 'react';

import { readDirTree } from '@/features/file/api/fileApi';
import { fileTreeOwner, useFileStore } from '@/features/file/store';
import { FILE_TREE_CHANGED_EVENT } from '@/shared/events';
import { useRefreshAction } from '@/shared/hooks/useRefreshAction';
import { useTauriEvent } from '@/shared/hooks/useTauriEvent';
import { useWindowFocus } from '@/shared/hooks/useWindowFocus';
import { activeWorkspaceKeyOf, activeWorkspaceSession } from '@/shared/store/workspaceStore';
import type { DirTreeResult, FileTreeChangedEvent, ProjectView } from '@/shared/types';
import { DEFAULT_TREE_DEPTH } from '@/shared/types/file';
import type { ProjectId } from '@/shared/utils/workspaceRef';

const FOCUS_REFRESH_DEBOUNCE_MS = 300;

export interface UseFileTreeSyncOptions {
  project: ProjectView | null;
  activeProjectId: ProjectId | null;
  /** 文件树根路径（worktree 或项目根） */
  fileRootPath: string | null;
  /** 面板在 dock 中是否可见 */
  isActive: boolean;
}

/** 非根单层读取（成本 O(变更)）；根按 DEFAULT_TREE_DEPTH 预扫初始结构。 */
function dirLoaderOf(projectId: ProjectId, dirPath: string): () => Promise<DirTreeResult> {
  return () =>
    readDirTree(
      activeWorkspaceSession(projectId),
      dirPath || null,
      dirPath ? 1 : DEFAULT_TREE_DEPTH,
    );
}

/**
 * 文件树同步编排：加载 / `file-tree-changed` 定向刷新 / 手动刷新统一写 `useFileStore`。
 *
 * 收敛点：非激活模块期间的刷新依赖事件推送，但平台 watcher 可能聚合丢事件，故在
 * 面板重新可见与窗口重新聚焦时各做一次静默兜底刷新；订阅回调只依赖原始身份值，
 * 避免 `project` 对象引用变化（如切分支）引发重订阅窗口丢事件。
 */
export function useFileTreeSync({
  project,
  activeProjectId,
  fileRootPath,
  isActive,
}: UseFileTreeSyncOptions) {
  const projectType = project?.type ?? null;
  const rawProjectId = project?.id ?? 'null';
  const treeProjectId = project ? (project.type === 'Local' ? activeProjectId : project.id) : null;
  const treeOwner = useMemo(
    () => (treeProjectId && fileRootPath ? fileTreeOwner(treeProjectId, fileRootPath) : null),
    [treeProjectId, fileRootPath],
  );

  const makeDirLoader = useCallback(
    (dirPath: string): (() => Promise<DirTreeResult>) => {
      if (treeProjectId) return dirLoaderOf(treeProjectId, dirPath);
      return () =>
        Promise.reject(
          new Error(
            `cannot load directory "${dirPath}": no active project (project=${rawProjectId}, root=${fileRootPath ?? 'null'})`,
          ),
        );
    },
    [treeProjectId, rawProjectId, fileRootPath],
  );

  const refreshLoadedTree = useCallback(
    (dirs?: string[]) => {
      if (!treeProjectId || !treeOwner) return;
      const store = useFileStore.getState();
      // owner 不一致说明树已切走或尚未加载，不得抢写归属
      if (store.owner !== treeOwner) return;
      void store.refreshTree(treeOwner, (dirPath) => dirLoaderOf(treeProjectId, dirPath), {
        silent: true,
        dirs,
      });
    },
    [treeProjectId, treeOwner],
  );

  const prevIsActiveRef = useRef(false);
  useEffect(() => {
    if (!isActive || !treeProjectId || !treeOwner) {
      prevIsActiveRef.current = isActive;
      return;
    }
    if (useFileStore.getState().owner !== treeOwner) {
      void useFileStore.getState().loadDir(treeOwner, '', dirLoaderOf(treeProjectId, ''));
    } else if (!prevIsActiveRef.current) {
      // 同一棵树重新可见：非强制 loadDir 会因 'loaded' 跳过旧缓存，改走静默全量刷新
      refreshLoadedTree();
    }
    prevIsActiveRef.current = isActive;
  }, [isActive, treeProjectId, treeOwner, refreshLoadedTree]);

  const handleTreeChanged = useCallback(
    ({ project_id, workspace_key, dirs }: FileTreeChangedEvent) => {
      if (!activeProjectId || projectType !== 'Local' || project_id !== activeProjectId) return;
      // 按 Workspace 定址：同名相对目录在不同工作树里含义不同
      if (workspace_key !== activeWorkspaceKeyOf(activeProjectId)) return;
      // 不限制 isActive：CSS 隐藏期间同样保持刷新；卸载场景由重新可见分支兜底
      refreshLoadedTree(dirs);
    },
    [activeProjectId, projectType, refreshLoadedTree],
  );
  useTauriEvent<FileTreeChangedEvent>(FILE_TREE_CHANGED_EVENT, handleTreeChanged);

  // 与 git status 聚焦刷新同一契约：兜住外部修改期间的 FSEvents 聚合 / inotify 溢出
  useWindowFocus(refreshLoadedTree, FOCUS_REFRESH_DEBOUNCE_MS);

  const refreshTree = useCallback(async () => {
    if (!treeProjectId || !treeOwner) return;
    await useFileStore
      .getState()
      .refreshTree(treeOwner, (dirPath) => dirLoaderOf(treeProjectId, dirPath));
  }, [treeProjectId, treeOwner]);
  const { busy: refreshing, onRefresh: handleRefresh } = useRefreshAction(refreshTree);

  return { handleRefresh, refreshing, treeOwner, treeProjectId, makeDirLoader };
}
