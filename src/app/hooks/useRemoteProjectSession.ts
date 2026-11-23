import { useCallback, useMemo } from 'react';

import { useConnectionStore } from '@/shared/store/connectionStore';
import { useProjectStore } from '@/shared/store/projectStore';
import type { AuthMethod, Project, RemoteEntrySession } from '@/shared/types';
import { remoteEntryOf } from '@/shared/utils/remoteProject';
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
  remoteAuthStore: Map<string, AuthMethod>;
  activeRemoteCheckoutPath: string | null;
  setRemoteOpenSessions: (updater: (prev: Set<string>) => Set<string>) => void;
  setPendingAuthEntry: React.Dispatch<React.SetStateAction<RemoteEntrySession | null>>;
}

/**
 * 远程项目会话派生逻辑：供给 EditorGroupLayout 的 `remoteProject` + 「输入凭据」动作。
 * 从 ProjectView 抽出，集中 Remote 环境判断与 store 查询。
 *
 * **不产出 `needsRemoteAuth`**：那是中心区路由的判据，唯一来源是
 * `useWorkspaceContentState`（它订阅 entries）。本 hook 再算一份就是第二个新鲜度 ——
 * 两个新鲜度即两个事实。这里只回答「能不能装配出可用的远程会话」，与「中心该路由到
 * 哪一态」是两件事，不该共用一个派生值。
 */
export function useRemoteProjectSession({
  activeProject,
  remoteAuthStore,
  activeRemoteCheckoutPath,
  setRemoteOpenSessions,
  setPendingAuthEntry,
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

  // 订阅 entries，不是 `getState()` 快照：条目在「添加连接」时才出现，快照读会让
  // 新条目的 auth 在下次无关重渲染前都拿不到（症状：凭据填完了，编辑器还是空）。
  const remoteEntries = useConnectionStore((s) => s.remoteEntries);

  const remoteProjectProp = useMemo(() => {
    if (!activeProject) return null;
    const entry = remoteEntryOf(activeProject, remoteEntries);
    if (!entry) return null;
    const auth = remoteAuthStore.get(entry.id);
    if (!auth) return null;
    const projectPath = activeRemoteCheckoutPath ?? activeProject.path;
    return {
      entryId: entry.id,
      projectId: activeProject.id,
      projectName: activeProject.name,
      projectPath,
      host: entry.host,
      port: entry.port,
      username: entry.username,
      auth,
      onSessionReady: onRemoteSessionReady,
    };
  }, [
    activeProject,
    remoteEntries,
    remoteAuthStore,
    activeRemoteCheckoutPath,
    onRemoteSessionReady,
  ]);

  // 命令路径（点「Enter Credentials」）读**当下**的 store 快照，不复用渲染期的订阅值：
  // handler 可能在很久以后才被触发。
  const handleEnterCredentials = useCallback(() => {
    const entry = remoteEntryOf(
      useProjectStore.getState().activeProject,
      useConnectionStore.getState().remoteEntries,
    );
    if (entry) setPendingAuthEntry(entry);
  }, [setPendingAuthEntry]);

  return { remoteProjectProp, onRemoteSessionReady, handleEnterCredentials };
}
