import { useCallback, useState } from 'react';

import { useProjectStore } from '@/shared/store/projectStore';
import type { AuthMethod, Project } from '@/shared/types';
import { remoteTargetOf } from '@/shared/utils/remoteProject';
import type { ProjectId } from '@/shared/utils/workspaceRef';

// eslint-disable-next-line import/no-restricted-paths -- shared hook depends on the project API (single existence entry point)
import { setRemoteProjectAuth } from '../../project/api/projectApi';

export interface RemoteAuthTarget {
  projectId: ProjectId;
  host: string;
  port: number;
  username: string;
}

export interface RemoteAuthRequest {
  /** 当前等着输凭据的连接；`null` = 不需要（非远程 / 已有凭据 / 用户已取消）。 */
  pendingAuthTarget: RemoteAuthTarget | null;
  /** 「Enter Credentials」入口：把用户显式取消过的请求重新打开。 */
  requestRemoteAuth: () => void;
  /** 取消：只关闭对话框，**不动**任何凭据状态。 */
  cancelRemoteAuth: () => void;
  /** 提交凭据：经命令写回后端 → 投影 → 落盘。失败抛出（对话框保留输入）。 */
  handleRemoteAuthSuccess: (auth: AuthMethod, remember: boolean) => Promise<void>;
}

/**
 * 「输入凭据」对话框的**唯一**编排点。
 *
 * 判据完全由 `projectStore.activeProject` 派生（`needsRemoteAuthOf`）：
 * 曾经由 `connectionStore.pendingAuthEntry` 决定，而它只会在「同一次会话里添加过连接」
 * 时被填充 —— 重启后恒为 `null`，于是凭据页与对话框永不出现（B2）。
 *
 * **`dismissedFor` 不是凭据的副本**：它只记「用户把哪个项目的凭据请求关掉了」，
 * 是纯 UI 瞬时态。凭据本身仍然只有一份（`environment.auth`）。
 */
export function useRemoteAuthRequest(saveSession: () => Promise<void>): RemoteAuthRequest {
  const activeProject = useProjectStore((state) => state.activeProject);
  const [dismissedFor, setDismissedFor] = useState<ProjectId | null>(null);

  const target = remoteTargetOf(activeProject);
  const projectId = activeProject?.id ?? null;
  const authUnset =
    activeProject?.environment.type === 'Remote' && target !== null
      ? activeProject.environment.auth === 'Unset'
      : false;
  const needsAuth = authUnset && projectId !== null && dismissedFor !== projectId;

  const pendingAuthTarget: RemoteAuthTarget | null =
    needsAuth && target && projectId ? { projectId, ...target } : null;

  const requestRemoteAuth = useCallback(() => {
    setDismissedFor(null);
  }, []);

  const cancelRemoteAuth = useCallback(() => {
    setDismissedFor(useProjectStore.getState().activeProject?.id ?? null);
  }, []);

  const handleRemoteAuthSuccess = useCallback(
    async (auth: AuthMethod, remember: boolean) => {
      const project: Project | null = useProjectStore.getState().activeProject;
      if (!project || project.environment.type !== 'Remote') {
        throw new Error('Credentials can only be applied to a remote project');
      }

      // ① 后端是唯一真相：命令成功前**不**写任何前端状态（禁止半态）。
      const updated = await setRemoteProjectAuth(project.id, auth, remember);

      // ② 投影（projects + activeProject 同一份事实的两个读面，一起换）
      useProjectStore.setState((state) => ({
        projects: state.projects.map((p) => (p.id === updated.id ? updated : p)),
        activeProject: state.activeProject?.id === updated.id ? updated : state.activeProject,
      }));

      // ③ 落盘（后端按 remember_credentials 决定是否把凭据写进 sessions.json）
      await saveSession();

      // 凭据就绪 ⇒ 用户不必再看到对话框（dismissed 标记随之失效）
      setDismissedFor(null);
    },
    [saveSession],
  );

  return { pendingAuthTarget, requestRemoteAuth, cancelRemoteAuth, handleRemoteAuthSuccess };
}
