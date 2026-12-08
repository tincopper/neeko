import { useEffect, useRef } from 'react';

import { useProjectStore } from '@/shared/store/projectStore';
import type { Project } from '@/shared/types';
import { connectionKeyOf } from '@/shared/utils/connectionIdentity';
import type { ProjectId } from '@/shared/utils/workspaceRef';

interface UseAppInitialGitRefreshParams {
  initializing: boolean;
  wslActionsWrap: { handleRefreshGit: (distro: string, projectId: ProjectId) => void };
  remoteActionsWrap: { handleRefreshGit: (entryId: string, projectId: ProjectId) => void };
}

/**
 * 启动完成后，为缺失 git_info 的 WSL/远程项目补一轮 git 刷新（仅一次）。
 * 从 useAppShell 抽出：ref 守卫保证整个生命周期只执行一轮。
 *
 * **输入只有 `projectStore.projects`**：曾经这里还要求「连接条目命中」与
 * 「`remoteAuthStore` 里有凭据」两道门槛 —— 而条目在重启后必然为空，于是整轮刷新
 * 一次都不跑（远程卡片永远停在无 git 信息）。凭据是否可用由命令自身报错，
 * 不该被当成「要不要刷新」的判据（那是把数据可用性写进了调度条件）。
 */
export function useAppInitialGitRefresh({
  initializing,
  wslActionsWrap,
  remoteActionsWrap,
}: UseAppInitialGitRefreshParams): void {
  const doneRef = useRef(false);
  useEffect(() => {
    if (initializing || doneRef.current) return;
    doneRef.current = true;

    const projects: Project[] = useProjectStore.getState().projects;
    for (const project of projects) {
      // 仅对缺少 git_info（undefined）的项目补刷新；
      // null 表示非 git 项目、已有值表示已刷新，均跳过。
      if (project.git_info !== undefined) continue;
      const env = project.environment;
      if (env.type === 'Wsl') {
        void wslActionsWrap.handleRefreshGit(env.distro, project.id);
      } else if (env.type === 'Remote') {
        const key = connectionKeyOf(env);
        if (key) void remoteActionsWrap.handleRefreshGit(key, project.id);
      }
    }
  }, [initializing, wslActionsWrap, remoteActionsWrap]);
}
