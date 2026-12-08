import { useCallback, useMemo } from 'react';

import type { AuthMethod, Project } from '@/shared/types';
import { remoteConnectionKey } from '@/shared/utils/connectionIdentity';
import { remoteAuthOf, remoteTargetOf } from '@/shared/utils/remoteProject';
import type { ProjectId } from '@/shared/utils/workspaceRef';

export interface RemoteProjectProp {
  entryId: string;
  projectId: ProjectId;
  projectName: string;
  projectPath: string;
  host: string;
  port: number;
  username: string;
  auth: AuthMethod;
  onSessionReady?: (pid: string) => void;
}

interface UseRemoteProjectSessionParams {
  activeProject: Project | null;
  activeRemoteCheckoutPath: string | null;
  setRemoteOpenSessions: (updater: (prev: Set<string>) => Set<string>) => void;
  /** 「Enter Credentials」入口（重新打开被用户取消过的凭据请求）。 */
  onRequestRemoteAuth: () => void;
}

/**
 * 远程项目会话派生逻辑：供给 EditorGroupLayout 的 `remoteProject` + 「输入凭据」动作。
 *
 * **凭据只有一个来源**：`activeProject.environment.auth`（`Unset` = 尚未提供）。
 * 曾经的 `remoteAuthStore` 是它的运行期副本，副本在重启后为空 ⇒ 远程项目既装不出
 * 终端会话，也永远进不了凭据页。删除副本后本 hook 不再订阅任何 store。
 *
 * **不产出 `needsRemoteAuth`**：那是中心区路由的判据，唯一来源是
 * `useWorkspaceContentState`。本 hook 只回答「能不能装配出可用的远程会话」。
 */
export function useRemoteProjectSession({
  activeProject,
  activeRemoteCheckoutPath,
  setRemoteOpenSessions,
  onRequestRemoteAuth,
}: UseRemoteProjectSessionParams): {
  remoteProjectProp: RemoteProjectProp | null;
  onRemoteSessionReady: (pid: string) => void;
  handleEnterCredentials: () => void;
} {
  const onRemoteSessionReady = useCallback(
    (pid: string) => {
      setRemoteOpenSessions((prev) => new Set(prev).add(pid));
    },
    [setRemoteOpenSessions],
  );

  const remoteProjectProp = useMemo(() => {
    if (!activeProject) return null;
    const target = remoteTargetOf(activeProject);
    if (!target) return null;
    const auth = remoteAuthOf(activeProject);
    if (!auth) return null;
    const projectPath = activeRemoteCheckoutPath ?? activeProject.path;
    return {
      // 连接身份 = 环境身份（与 `groupProjects` 的分组键同一实现）
      entryId: remoteConnectionKey(target),
      projectId: activeProject.id,
      projectName: activeProject.name,
      projectPath,
      host: target.host,
      port: target.port,
      username: target.username,
      auth,
      onSessionReady: onRemoteSessionReady,
    };
  }, [activeProject, activeRemoteCheckoutPath, onRemoteSessionReady]);

  return {
    remoteProjectProp,
    onRemoteSessionReady,
    handleEnterCredentials: onRequestRemoteAuth,
  };
}
