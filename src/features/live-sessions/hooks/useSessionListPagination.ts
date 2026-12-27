import { useCallback, useState } from 'react';

import { isSameSession } from '@/shared/selectors/liveSessionSelectors';
import type { SessionView } from '@/shared/types/liveSessions';

interface PaginationState {
  total: number;
  visibleCount: number;
}

/**
 * 单元会话列表的分页编排：展开步进、新会话回第一页、前台会话自动可见。
 *
 * 前台可见性是派生值（不写进 `visibleCount`）；条数变化用渲染期 state 调整而非 `useEffect`，
 * 避免先渲染一帧旧分页再纠正的闪动。
 */
export function useSessionListPagination(
  sessions: readonly SessionView[],
  activeSession: SessionView | null,
  pageSize: number,
) {
  const [pagination, setPagination] = useState<PaginationState>({
    total: sessions.length,
    visibleCount: pageSize,
  });
  if (pagination.total !== sessions.length) {
    setPagination({
      total: sessions.length,
      visibleCount: sessions.length > pagination.total ? pageSize : pagination.visibleCount,
    });
  }

  const activeIndex = activeSession
    ? sessions.findIndex((session) => isSameSession(session, activeSession))
    : -1;
  const visibleCount =
    activeIndex >= 0 ? Math.max(pagination.visibleCount, activeIndex + 1) : pagination.visibleCount;

  const showMore = useCallback(() => {
    setPagination((prev) => ({ ...prev, visibleCount: prev.visibleCount + pageSize }));
  }, [pageSize]);

  return {
    visibleSessions: sessions.slice(0, visibleCount),
    remainingCount: Math.max(0, sessions.length - visibleCount),
    showMore,
  };
}
