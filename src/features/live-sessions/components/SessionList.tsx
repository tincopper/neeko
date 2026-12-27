import React from 'react';

import { useNowTick } from '@/shared/hooks/useNowTick';
import { isSameSession } from '@/shared/selectors/liveSessionSelectors';
import type { SessionView } from '@/shared/types/liveSessions';

import { useSessionListPagination } from '../hooks/useSessionListPagination';

import SessionListRow from './SessionListRow';

const DEFAULT_MAX_ROWS = 10;
const RELATIVE_TIME_TICK_MS = 10_000;

interface SessionListProps {
  sessions: readonly SessionView[];
  /** 点击会话行：由调用方决定激活哪个 tab（本组件不碰 store / IPC）。 */
  onActivate?: (session: SessionView) => void;
  /** 当前前台会话（仅用于高亮与自动纳入可见页）。 */
  activeSession?: SessionView | null;
  /** 不传则不显示改名入口（能力由调用方注入）。 */
  onRename?: (session: SessionView, title: string) => void;
  /** 删除确认由调用方负责。 */
  onDelete?: (session: SessionView) => void;
  /** 每页行数（超过它折叠，点「显示更多」再放出同样多条）。 */
  maxRows?: number;
}

const SessionList: React.FC<SessionListProps> = ({
  sessions,
  onActivate,
  onRename,
  onDelete,
  activeSession = null,
  maxRows = DEFAULT_MAX_ROWS,
}) => {
  const { visibleSessions, remainingCount, showMore } = useSessionListPagination(
    sessions,
    activeSession,
    maxRows,
  );
  // 单个节拍服务整张列表，避免每行各起一个定时器。
  const now = useNowTick(RELATIVE_TIME_TICK_MS);
  if (sessions.length === 0) return null;

  return (
    <div className="flex flex-col gap-0.5 pb-1" role="list">
      {visibleSessions.map((session) => (
        <SessionListRow
          key={`${session.kind}:${session.sessionId}`}
          session={session}
          isActive={isSameSession(session, activeSession)}
          now={now}
          onActivate={onActivate}
          onRename={onRename}
          onDelete={onDelete}
        />
      ))}
      {remainingCount > 0 ? (
        <button
          type="button"
          className="px-1.5 py-0.5 text-left text-[0.82em] text-text-muted cursor-pointer hover:text-text-primary transition-colors"
          onClick={showMore}
        >
          显示更多（还有 {remainingCount} 条）
        </button>
      ) : null}
    </div>
  );
};

export default React.memo(SessionList);
