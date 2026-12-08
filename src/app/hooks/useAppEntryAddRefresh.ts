import { useCallback } from 'react';

import type { ConnectionProjectInput, Project } from '@/shared/types';
import { remoteConnectionKey } from '@/shared/utils/connectionIdentity';
import type { ProjectId } from '@/shared/utils/workspaceRef';

interface ConnectionProjectAddHandler {
  (input: ConnectionProjectInput): Promise<Project>;
}

interface UseAppEntryAddRefreshParams {
  handleWSLEntryAdd: ConnectionProjectAddHandler;
  wslActionsWrap: { handleRefreshGit: (distro: string, projectId: ProjectId) => void };
  handleRemoteEntryAdd: ConnectionProjectAddHandler;
  remoteActionsWrap: { handleRefreshGit: (entryId: string, projectId: ProjectId) => void };
}

/**
 * 新增连接项目后：入库 + 对缺失 git_info 的项目补一轮 git 刷新。
 *
 * 刷新对象是**后端刚创建并返回的那个项目**（不再是「条目里那一串项目」）：条目只是
 * 过渡期的凭据/寻址缓存，重启后并不存在，不能当作待刷新集合的输入。
 */
export function useAppEntryAddRefresh({
  handleWSLEntryAdd,
  wslActionsWrap,
  handleRemoteEntryAdd,
  remoteActionsWrap,
}: UseAppEntryAddRefreshParams): {
  handleWslEntryAddRefresh: ConnectionProjectAddHandler;
  handleRemoteEntryAddRefresh: ConnectionProjectAddHandler;
} {
  const handleWslEntryAddRefresh = useCallback(
    async (input: ConnectionProjectInput) => {
      const project = await handleWSLEntryAdd(input);
      if (!project.git_info && input.environment.type === 'Wsl') {
        void wslActionsWrap.handleRefreshGit(input.environment.distro, project.id);
      }
      return project;
    },
    [handleWSLEntryAdd, wslActionsWrap],
  );

  const handleRemoteEntryAddRefresh = useCallback(
    async (input: ConnectionProjectInput) => {
      const project = await handleRemoteEntryAdd(input);
      if (!project.git_info && input.environment.type === 'Remote') {
        void remoteActionsWrap.handleRefreshGit(remoteConnectionKey(input.environment), project.id);
      }
      return project;
    },
    [handleRemoteEntryAdd, remoteActionsWrap],
  );

  return { handleWslEntryAddRefresh, handleRemoteEntryAddRefresh };
}
