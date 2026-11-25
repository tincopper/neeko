import { useEffect } from 'react';

import { useProjectStore } from '@/shared/store/projectStore';

import { isLiveDebugSession, sessionsForProject } from '../store/debug/sessionSelectors';
import { useDebugStore } from '../store/debugStore';

/**
 * 项目切换时释放旧项目全部 live Debug session。
 *
 * 历史 record 保留在前端，便于用户返回项目后查看终态上下文；只有后端 live 资源被逐条停止。
 */
export function useDebugSessionLifecycle() {
  const activeProjectId = useProjectStore((s) => s.activeProject?.id ?? null);

  useEffect(() => {
    const state = useDebugStore.getState();
    const oldProjectIds = new Set(
      Object.values(state.sessionsById)
        .map((record) => record.info.projectId)
        .filter((projectId) => projectId !== activeProjectId),
    );
    for (const projectId of oldProjectIds) {
      if (sessionsForProject(state, projectId).some((record) => isLiveDebugSession(record.info))) {
        void state.stopSilent(projectId);
      }
    }
  }, [activeProjectId]);
}
