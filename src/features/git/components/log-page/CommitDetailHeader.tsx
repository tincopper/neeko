import { useMemo } from 'react';

import type { CommitDetail } from '@/features/git/types';
import { cn } from '@/lib/utils';
import { useCopyToClipboard } from '@/shared/hooks/useCopyToClipboard';

import { refStyle } from '../gitlog/commitListUtils';

import { AuthorAvatar } from './AuthorAvatar';
import { formatLogAbsoluteTime, formatLogRelativeTime, parseDetailRefs } from './filterUtils';

export interface CommitDetailHeaderProps {
  detail: CommitDetail;
  branches: string[];
  expanded: boolean;
  onToggleExpanded: (expanded: boolean) => void;
}

const COLLAPSED_BODY_LINES = 3;

/** Commit detail header: title, collapsible body, author, metadata and ref pills. */
export function CommitDetailHeader({
  detail,
  branches,
  expanded,
  onToggleExpanded,
}: CommitDetailHeaderProps) {
  const copyToClipboard = useCopyToClipboard();
  const refs = useMemo(() => parseDetailRefs(detail.refs), [detail.refs]);

  const { title, bodyLines } = useMemo(() => {
    const lines = detail.message.replace(/\r\n/g, '\n').split('\n');
    const first = (lines[0] ?? '').trim();
    const rest = lines.slice(1);
    while (rest.length > 0 && rest[0].trim() === '') rest.shift();
    while (rest.length > 0 && rest[rest.length - 1].trim() === '') rest.pop();
    return { title: first, bodyLines: rest };
  }, [detail.message]);

  const collapsible = bodyLines.length > COLLAPSED_BODY_LINES;
  const visibleLines =
    expanded || !collapsible ? bodyLines : bodyLines.slice(0, COLLAPSED_BODY_LINES);
  const remaining = bodyLines.length - COLLAPSED_BODY_LINES;
  const absTime = formatLogAbsoluteTime(detail.timestamp);
  const relTime = formatLogRelativeTime(detail.timestamp);

  return (
    <div
      className="flex flex-col gap-1.5 border-b border-border/40 p-3"
      data-testid="detail-header"
    >
      <div className="flex flex-wrap items-start gap-1.5">
        <h3 className="min-w-0 break-words text-[calc(var(--font-size)+1px)] font-semibold leading-snug text-text-primary">
          {title}
        </h3>
        {refs.map((ref) => (
          <span
            key={ref.name}
            className={cn(
              'mt-0.5 shrink-0 rounded px-1 py-px text-[calc(var(--font-size)-3px)] font-medium leading-none',
              refStyle(ref.kind),
            )}
            title={ref.name}
          >
            {ref.name}
          </span>
        ))}
      </div>

      {bodyLines.length > 0 ? (
        <div className="flex flex-col gap-0.5">
          <div
            data-testid="detail-message-body"
            className="whitespace-pre-wrap break-words text-[calc(var(--font-size)-1px)] leading-relaxed text-text-secondary"
          >
            {visibleLines.join('\n')}
          </div>
          {collapsible ? (
            <button
              type="button"
              data-testid="detail-body-toggle"
              className="self-start text-[calc(var(--font-size)-2px)] text-accent-blue hover:underline cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-blue"
              onClick={() => onToggleExpanded(!expanded)}
            >
              {expanded ? 'Collapse' : `Show ${remaining} more lines`}
            </button>
          ) : null}
        </div>
      ) : null}

      <div className="flex min-w-0 items-center gap-1.5" data-testid="detail-author-row">
        <AuthorAvatar name={detail.author} size="md" />
        <span className="shrink-0 text-[calc(var(--font-size)-1px)] font-medium text-text-primary">
          {detail.author}
        </span>
        <span className="min-w-0 truncate text-[calc(var(--font-size)-2px)] text-text-muted">
          {detail.email}
        </span>
      </div>

      <div className="flex flex-col gap-0.5 text-[calc(var(--font-size)-2px)] text-text-muted">
        <span data-testid="detail-time" title={absTime}>
          {absTime} · {relTime}
        </span>
        <span>
          Commit{' '}
          <button
            type="button"
            data-testid="detail-commit-hash"
            title="Copy full commit hash"
            className="font-mono text-accent-blue hover:underline cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-blue"
            onClick={() => void copyToClipboard(detail.hash, 'commit hash')}
          >
            {detail.short_hash}
          </button>
        </span>
        <span data-testid="detail-parents">
          Parents{' '}
          {detail.parents.length > 0 ? (
            <span className="font-mono">{detail.parents.map((p) => p.slice(0, 7)).join(' ')}</span>
          ) : (
            '—'
          )}
        </span>
        <span data-testid="detail-branches" className="truncate">
          Branches {branches.length > 0 ? branches.join(', ') : '—'}
        </span>
      </div>
    </div>
  );
}
