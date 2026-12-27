import React, { useCallback } from 'react';

import { AgentIcon } from '@/features/agent';
import { cn } from '@/lib/utils';
import HoverActionSlot, { META_FADE_GROUP_CLASSES } from '@/shared/components/HoverActionSlot';
import InlineRenameInput from '@/shared/components/InlineRenameInput';
import SessionRowMenu from '@/shared/components/SessionRowMenu';
import SessionStatusIcon from '@/shared/components/SessionStatusIcon';
import { useInlineRename } from '@/shared/hooks/useInlineRename';
import { shouldShowSessionRowStatus } from '@/shared/selectors/liveSessionSelectors';
import { useAgentStore } from '@/shared/store/agentStore';
import type { SessionView } from '@/shared/types/liveSessions';
import { DEFAULT_AGENT_ICON } from '@/shared/utils/agents';
import { formatRelativeTime } from '@/shared/utils/relativeTime';

import { useSessionRowOverlay } from '../hooks/useSessionRowOverlay';

interface SessionListRowProps {
  session: SessionView;
  isActive: boolean;
  now: number;
  onActivate?: (session: SessionView) => void;
  onRename?: (session: SessionView, title: string) => void;
  onDelete?: (session: SessionView) => void;
}

const AGENT_ICON_CLASS = 'w-[13px] h-[13px] shrink-0 object-contain';

const SessionListRow: React.FC<SessionListRowProps> = ({
  session,
  isActive,
  now,
  onActivate,
  onRename,
  onDelete,
}) => {
  const agentIcon = useAgentStore(
    (s) =>
      (session.agentId
        ? s.agents?.find((agent) => agent.id === session.agentId)?.icon
        : undefined) ?? DEFAULT_AGENT_ICON,
  );
  const ago = formatRelativeTime(session.updatedAt, now);
  // wire 上 title 恒非空（后端已补占位标签），渲染层不再判空兜底（红线 17）。
  const visibleStatus = shouldShowSessionRowStatus(session.state) ? session.state : null;
  const hasMeta = ago !== '' || visibleStatus !== null;
  const hasToolbar = Boolean(onRename || onDelete);

  const { showActions, setMenuOpen } = useSessionRowOverlay();

  const handleCommitRename = useCallback(
    (next: string) => onRename?.(session, next),
    [onRename, session],
  );
  const {
    draft,
    setDraft,
    start: enterRename,
    cancel: cancelRename,
    commit: commitRename,
  } = useInlineRename(session.title, handleCommitRename);

  // 改名分支挂载时 DropdownMenu 同步卸载，Radix onClose 不再回调 ⇒ 进编辑前必须先显式关菜单。
  const startRename = useCallback(() => {
    setMenuOpen(false);
    enterRename();
  }, [enterRename, setMenuOpen]);

  const handleActivate = useCallback(() => {
    onActivate?.(session);
  }, [onActivate, session]);

  const handleDelete = useCallback(() => {
    onDelete?.(session);
  }, [onDelete, session]);

  const rowClass = cn(
    'group/session relative flex w-full items-center gap-1.5 rounded-[5px] pl-2 pr-1.5 py-1 transition-colors',
    'hover:bg-bg-hover',
    !showActions && isActive && 'row-current',
    showActions && 'bg-bg-hover',
  );

  const agentIconNode = <AgentIcon icon={agentIcon} size={13} className={AGENT_ICON_CLASS} />;

  if (draft !== null) {
    return (
      <div className={rowClass}>
        {agentIconNode}
        <InlineRenameInput
          value={draft}
          onChange={setDraft}
          onCommit={commitRename}
          onCancel={cancelRename}
          className="text-[0.92em] font-normal"
        />
      </div>
    );
  }

  return (
    // 外层画整行底色与选中态；工具栏是绝对覆盖的兄弟节点，不抢占行点击。
    <div className={rowClass} role="listitem">
      <button
        type="button"
        aria-current={isActive}
        className={cn(
          'flex min-w-0 flex-1 items-center gap-1.5 text-left',
          'cursor-pointer focus-visible:outline-2 focus-visible:outline-accent-blue',
        )}
        title={session.title}
        onClick={handleActivate}
        onDoubleClick={onRename ? startRename : undefined}
      >
        {agentIconNode}
        <span className="min-w-0 flex-1 truncate text-[0.92em] text-text-primary">
          {session.title}
        </span>
        {hasMeta ? (
          <span
            data-testid="session-row-meta"
            className={cn(
              'flex shrink-0 items-center gap-1.5 transition-opacity',
              META_FADE_GROUP_CLASSES.session,
              'group-focus-within/session:opacity-0',
              showActions ? 'opacity-0' : null,
            )}
          >
            {ago ? (
              <span className="shrink-0 font-mono text-[0.78em] text-text-muted tabular-nums">
                {ago}
              </span>
            ) : null}
            <SessionStatusIcon status={visibleStatus} size={6} />
          </span>
        ) : null}
      </button>
      {hasToolbar ? (
        <HoverActionSlot testId="session-row-actions" group="session" forceShow={showActions}>
          <SessionRowMenu
            sessionTitle={session.title}
            onOpenChange={setMenuOpen}
            onRename={onRename ? startRename : undefined}
            onDelete={onDelete ? handleDelete : undefined}
          />
        </HoverActionSlot>
      ) : null}
    </div>
  );
};

export default React.memo(SessionListRow);
