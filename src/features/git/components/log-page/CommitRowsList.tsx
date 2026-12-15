import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';

import type { CommitEntry } from '@/features/git/types';
import { cn } from '@/lib/utils';

import type { LogFocusZone } from '../../hooks/log-page/useLogKeyboardNav';
import CommitGraph, {
  BRANCH_SPACING,
  LOG_PAGE_GRAPH_METRICS,
  NODE_RADIUS,
  computeRowMaxX,
} from '../gitlog/CommitGraph';
import { computeLayout } from '../gitlog/commitGraphLayout';
import { TEXT_AFTER_DOT_GAP, graphWidthForCols } from '../gitlog/commitListUtils';
import { useFixedVirtualScroll } from '../gitlog/useFixedVirtualScroll';

import { CommitRow } from './CommitRow';

const ROW_HEIGHT = LOG_PAGE_GRAPH_METRICS.rowHeight;
const SKELETON_ROWS = [0, 1, 2, 3, 4, 5, 6, 7];

export interface CommitRowsListProps {
  commits: CommitEntry[];
  selectedHash: string | null;
  loading: boolean;
  loadingMore: boolean;
  hasMore: boolean;
  error: string | null;
  hasActiveFilters: boolean;
  focusZone: LogFocusZone;
  onSelectCommit: (hash: string) => void;
  /** Right-click on a commit row: pointer position + commit (host opens the shared ContextMenu). */
  onCommitContextMenu?: (position: { x: number; y: number }, commit: CommitEntry) => void;
  onLoadMore: () => void;
  onRetry: () => void;
  onClearFilters: () => void;
  /** Changes (revision / filters / workspace) reset the scroll position to the top. */
  listResetKey: string;
}

function ListSkeleton() {
  return (
    <div className="flex flex-col gap-2 p-2" data-testid="commit-rows-loading">
      {SKELETON_ROWS.map((i) => (
        <div
          key={i}
          className="h-4 animate-pulse rounded bg-bg-tertiary"
          style={{ width: `${60 + (i % 3) * 12}%` }}
        />
      ))}
    </div>
  );
}

/** Virtualized single-line commit list with the reused DAG graph overlay. */
function CommitRowsListComponent({
  commits,
  selectedHash,
  loading,
  loadingMore,
  hasMore,
  error,
  hasActiveFilters,
  focusZone,
  onSelectCommit,
  onCommitContextMenu,
  onLoadMore,
  onRetry,
  onClearFilters,
  listResetKey,
}: CommitRowsListProps) {
  const [hoveredHash, setHoveredHash] = useState<string | null>(null);
  const scrollElRef = useRef<HTMLDivElement | null>(null);
  const { containerRef, sentinelRef, handleScroll, startIndex, endIndex, offsetY, totalHeight } =
    useFixedVirtualScroll({
      rowCount: commits.length,
      rowHeight: ROW_HEIGHT,
      hasMore,
      loadingMore,
      onLoadMore,
    });
  const setContainerRef = useCallback(
    (el: HTMLDivElement | null) => {
      containerRef(el);
      scrollElRef.current = el;
    },
    [containerRef],
  );

  const rowMaxX = useMemo(() => computeRowMaxX(commits, LOG_PAGE_GRAPH_METRICS), [commits]);
  const { maxColUsed } = useMemo(() => computeLayout(commits), [commits]);
  const { fullWidth, visibleWidth } = useMemo(
    () => graphWidthForCols(maxColUsed, BRANCH_SPACING, NODE_RADIUS),
    [maxColUsed],
  );

  // Revision / filter changes jump back to the first page (top).
  useEffect(() => {
    const el = scrollElRef.current;
    if (el) el.scrollTop = 0;
  }, [listResetKey]);

  // Keep the keyboard-selected row visible.
  useEffect(() => {
    const el = scrollElRef.current;
    if (!selectedHash || !el) return;
    const idx = commits.findIndex((c) => c.hash === selectedHash);
    if (idx < 0) return;
    const top = idx * ROW_HEIGHT;
    const bottom = top + ROW_HEIGHT;
    if (top < el.scrollTop) el.scrollTop = top;
    else if (bottom > el.scrollTop + el.clientHeight) {
      el.scrollTop = bottom - el.clientHeight;
    }
  }, [selectedHash, commits]);

  if (loading && commits.length === 0) return <ListSkeleton />;
  if (error && commits.length === 0) {
    return (
      <div
        data-testid="commit-rows-error"
        className="flex flex-col items-center gap-2 p-4 text-center"
      >
        <span className="text-[calc(var(--font-size)-1px)] text-accent-red">{error}</span>
        <button
          type="button"
          data-testid="commit-rows-retry"
          className="rounded-md border border-border px-2 py-0.5 text-[calc(var(--font-size)-1px)] text-text-secondary hover:bg-bg-hover hover:text-text-primary cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-blue"
          onClick={onRetry}
        >
          Retry
        </button>
      </div>
    );
  }
  if (commits.length === 0) {
    return (
      <div
        data-testid="commit-rows-empty"
        className="flex flex-col items-center gap-2 p-4 text-center"
      >
        <span className="text-[calc(var(--font-size)-1px)] text-text-muted">
          {hasActiveFilters ? 'No matching commits' : 'No commits'}
        </span>
        {hasActiveFilters ? (
          <button
            type="button"
            data-testid="commit-rows-clear-filters"
            className="rounded-md border border-border px-2 py-0.5 text-[calc(var(--font-size)-1px)] text-text-secondary hover:bg-bg-hover hover:text-text-primary cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-blue"
            onClick={onClearFilters}
          >
            Clear filters
          </button>
        ) : null}
      </div>
    );
  }

  return (
    <div
      ref={setContainerRef}
      role="listbox"
      aria-label="Commits"
      data-testid="commit-rows-list"
      data-focus-zone={focusZone}
      className={cn(
        'h-full min-h-0 overflow-auto focus-visible:outline-none',
        focusZone === 'commits' && 'ring-1 ring-inset ring-accent-blue/25',
      )}
      onScroll={handleScroll}
    >
      {error ? (
        <div className="flex items-center gap-2 border-b border-border px-2 py-1 text-[calc(var(--font-size)-2px)] text-accent-red">
          <span className="truncate">{error}</span>
          <button
            type="button"
            className="shrink-0 underline cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-blue"
            onClick={onRetry}
          >
            Retry
          </button>
        </div>
      ) : null}
      <div className="relative w-full min-w-0" style={{ height: totalHeight }}>
        <div
          className="pointer-events-none absolute left-0 top-0 z-30 shrink-0 overflow-x-auto overflow-y-hidden"
          style={{ width: visibleWidth }}
        >
          <div style={{ width: fullWidth }}>
            <CommitGraph
              commits={commits}
              metrics={LOG_PAGE_GRAPH_METRICS}
              selectedHash={selectedHash}
              hoveredHash={hoveredHash}
              onSelectCommit={onSelectCommit}
            />
          </div>
        </div>
        <div style={{ transform: `translateY(${offsetY}px)` }}>
          {commits.slice(startIndex, endIndex + 1).map((commit, sliceIdx) => {
            const rowIdx = startIndex + sliceIdx;
            return (
              <CommitRow
                key={commit.hash}
                commit={commit}
                textLeft={(rowMaxX[rowIdx] ?? 0) + TEXT_AFTER_DOT_GAP}
                isSelected={commit.hash === selectedHash}
                isHovered={hoveredHash === commit.hash}
                onHover={setHoveredHash}
                onSelect={onSelectCommit}
                onContextMenu={onCommitContextMenu}
              />
            );
          })}
        </div>
        {hasMore ? (
          <div
            ref={sentinelRef}
            className="absolute w-full text-center text-[calc(var(--font-size)-2px)] text-text-muted"
            style={{ top: Math.max(0, totalHeight - ROW_HEIGHT), height: ROW_HEIGHT }}
          >
            {loadingMore ? 'Loading more…' : ''}
          </div>
        ) : null}
      </div>
    </div>
  );
}

export const CommitRowsList = memo(CommitRowsListComponent);
