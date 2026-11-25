import { useProjectStore } from '@/shared/store/projectStore';

import { selectedSessionInfoForProject } from '../store/debug/sessionSelectors';
import { useDebugStore } from '../store/debugStore';
import type { DapSessionInfo } from '../types';

/** 当前项目选中调试目标的公开 session 投影；项目过滤与选择校验共用唯一 selector。 */
export function useVisibleDebugSession(): DapSessionInfo | null {
  const activeProjectId = useProjectStore((s) => s.activeProject?.id ?? null);
  return useDebugStore((state) => selectedSessionInfoForProject(state, activeProjectId));
}
