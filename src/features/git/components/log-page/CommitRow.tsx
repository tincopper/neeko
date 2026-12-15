import { memo } from 'react';

import type { CommitEntry } from '@/features/git/types';
import { cn } from '@/lib/utils';

import { LOG_PAGE_GRAPH_METRICS } from '../gitlog/CommitGraph';
import {
  formatRefsList,
  formatRefs,
  parseCommitMessage,
  refStyle,
} from '../gitlog/commitListUtils';

import { AuthorAvatar } from './AuthorAvatar';
import { formatLogAbsoluteTime, formatLogRelativeTime } from './filterUtils';

export interface CommitRowProps {
  commit: CommitEntry;
  /** Left padding so the message clears the graph lane(s) for this row. */
  textLeft: number;
  isSelected: boolean;
  isHovered: boolean;
  onHover: (hash: string | null) => void;
  onSelect: (hash: string) => void;
  /** Right-click: pointer position + commit (host opens the shared ContextMenu). */
  onContextMenu?: (position: { x: number; y: number }, commit: CommitEntry) => void;
}

/** Compact single-line commit row for the bottom Git log panel (28px). */
export const CommitRow = memo(function CommitRow({
  commit,
  textLeft,
  isSelected,
  isHovered,
  onHover,
  onSelect,
  onContextMenu,
}: CommitRowProps) {
  const { header } = parseCommitMessage(commit.message);
  const refs = commit.refs_list?.length
    ? formatRefsList(commit.refs_list)
    : commit.refs
      ? formatRefs(commit.refs)
      : null;
  const refPillStyle = refs?.kind ? refStyle(refs.kind) : 'bg-accent-yellow/10 text-accent-yellow';
  const relTime = formatLogRelativeTime(commit.timestamp);
  const absTime = formatLogAbsoluteTime(commit.timestamp);

  return (
    <div
      role="option"
      aria-selected={isSelected}
      tabIndex={0}
      data-testid={`commit-row-${commit.hash}`}
      title={header}
      className={cn(
        'relative z-10 flex min-w-0 cursor-pointer items-center gap-1.5 pr-2 outline-none',
        'focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-accent-blue/60',
        'transition-colors duration-100',
        isSelected ? 'bg-accent-blue/10' : isHovered ? 'bg-bg-hover' : undefined,
      )}
      style={{ height: LOG_PAGE_GRAPH_METRICS.rowHeight, paddingLeft: textLeft }}
      onMouseEnter={() => onHover(commit.hash)}
      onMouseLeave={() => onHover(null)}
      onClick={() => onSelect(commit.hash)}
      onContextMenu={(e) => {
        e.preventDefault();
        e.stopPropagation();
        if (!isSelected) onSelect(commit.hash);
        onContextMenu?.({ x: e.clientX, y: e.clientY }, commit);
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onSelect(commit.hash);
        }
      }}
    >
      <span className="min-w-0 flex-1 truncate text-[var(--font-size)] leading-none text-text-primary">
        {header}
      </span>
      {refs ? (
        <span
          className={cn(
            'max-w-[120px] shrink-0 truncate rounded px-1 py-px text-[calc(var(--font-size)-3px)] font-medium leading-none',
            refPillStyle,
          )}
          title={refs.title}
        >
          {refs.primary}
          {refs.extraCount > 0 ? ` +${refs.extraCount}` : ''}
        </span>
      ) : null}
      <span className="flex shrink-0 items-center gap-1" title={commit.author}>
        <AuthorAvatar name={commit.author} />
        <span className="max-w-[72px] truncate text-[calc(var(--font-size)-2px)] text-text-secondary">
          {commit.author}
        </span>
      </span>
      <span
        className="w-[64px] shrink-0 truncate text-right text-[calc(var(--font-size)-2px)] tabular-nums text-text-muted"
        title={absTime}
      >
        {relTime}
      </span>
    </div>
  );
});
