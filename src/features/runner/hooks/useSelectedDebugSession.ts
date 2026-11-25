import { useMemo } from 'react';

import { useProjectStore } from '@/shared/store/projectStore';

import {
  selectedSessionIdForProject,
  selectedSessionForProject,
  sessionsForProject,
} from '../store/debug/sessionSelectors';
import { useDebugStore } from '../store/debugStore';

/**
 * 当前项目的 Debug session 投影。
 *
 * session 注册表与 selected id 都来自 debug store；列表和当前 record 只在这里派生，
 * 面板各子区不再各自解释「当前 session」的回退规则。
 */
const EMPTY_SESSIONS: readonly never[] = Object.freeze([]);

export function useSelectedDebugSession() {
  const projectId = useProjectStore((s) => s.activeProject?.id ?? null);
  const sessionsById = useDebugStore((s) => s.sessionsById);
  const selectedSessionIdByProject = useDebugStore((s) => s.selectedSessionIdByProject);

  const selection = useMemo(() => {
    const state = { sessionsById, selectedSessionIdByProject };
    const selectedSessionId = selectedSessionIdForProject(state, projectId);
    return {
      sessions: projectId ? sessionsForProject(state, projectId) : EMPTY_SESSIONS,
      selectedSessionId,
      record: selectedSessionForProject(state, projectId),
    };
  }, [sessionsById, selectedSessionIdByProject, projectId]);

  return { projectId, ...selection };
}
