import { memo, type RefObject } from 'react';

import type { GitRefTree } from '@/features/git/types';
import { cn } from '@/lib/utils';
import { Search, X } from '@/shared/components/icons';
import { RefreshIconButton } from '@/shared/components/RefreshIconButton';
import { useMeasure } from '@/shared/hooks';
import { Input } from '@/ui/Input';

import { AuthorFilterMenu } from './AuthorFilterMenu';
import { BranchFilterMenu } from './BranchFilterMenu';
import { DateFilterMenu } from './DateFilterMenu';
import {
  formatCommitCount,
  toolbarDensityForWidth,
  type BranchFilter,
  type DatePreset,
} from './filterUtils';
import { PathFilterMenu } from './PathFilterMenu';

export interface GitLogToolbarProps {
  searchInput: string;
  onSearchInputChange: (value: string) => void;
  searchInputRef: RefObject<HTMLInputElement>;
  tree: GitRefTree | null;
  branchFilter: BranchFilter;
  onBranchFilterChange: (filter: BranchFilter) => void;
  aheadBehind: { ahead: number; behind: number } | null;
  author: string | null;
  authors: string[];
  currentAuthor: string | null;
  onAuthorChange: (author: string | null) => void;
  datePreset: DatePreset;
  onDatePresetChange: (preset: DatePreset) => void;
  path: string | null;
  paths: string[];
  onPathChange: (path: string | null) => void;
  total: number;
  loading: boolean;
  onRefresh: () => void;
  hasActiveFilters: boolean;
  onClearFilters: () => void;
}

/** Toolbar: search + branch/author/date/path filter menus + result count + refresh. */
function GitLogToolbarComponent({
  searchInput,
  onSearchInputChange,
  searchInputRef,
  tree,
  branchFilter,
  onBranchFilterChange,
  aheadBehind,
  author,
  authors,
  currentAuthor,
  onAuthorChange,
  datePreset,
  onDatePresetChange,
  path,
  paths,
  onPathChange,
  total,
  loading,
  onRefresh,
  hasActiveFilters,
  onClearFilters,
}: GitLogToolbarProps) {
  // Measure the toolbar itself so the controls collapse (icon-only) when the panel is
  // dragged narrower. Width 0 = not measured yet (including jsdom) → expanded.
  const { containerRef, width } = useMeasure();
  const compact = toolbarDensityForWidth(width) === 'compact';

  return (
    <div
      ref={containerRef}
      data-testid="git-log-toolbar"
      className="flex min-w-0 shrink-0 items-center gap-1.5 border-b border-border/40 px-2 py-1.5"
    >
      {/* Fixed max width + shrinkable search: widening the panel must NOT grow the search
          field (the right-hand spacer absorbs it); narrowing shrinks it down to its min. */}
      <div
        data-testid="log-search-wrap"
        className={cn(
          'relative shrink-0',
          compact ? 'flex-[0_1_150px] min-w-[80px]' : 'flex-[0_1_220px] min-w-[120px]',
        )}
      >
        <Search
          size={12}
          className="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 text-text-muted"
        />
        <Input
          ref={searchInputRef}
          type="text"
          size="sm"
          value={searchInput}
          onChange={(e) => onSearchInputChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              e.preventDefault();
              onSearchInputChange('');
            }
          }}
          placeholder="Filter by message or commit hash (⌘F)"
          aria-label="Filter commits by message or commit hash"
          data-testid="log-search-input"
          className="pl-6 pr-6 font-sans text-[var(--font-size)]"
        />
        {searchInput ? (
          <button
            type="button"
            title="Clear search"
            aria-label="Clear search"
            data-testid="log-search-clear"
            className="absolute right-1 top-1/2 inline-flex size-4 -translate-y-1/2 items-center justify-center rounded text-text-muted hover:bg-bg-hover hover:text-text-primary cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-blue"
            onClick={() => onSearchInputChange('')}
          >
            <X size={10} />
          </button>
        ) : null}
      </div>

      <BranchFilterMenu
        tree={tree}
        value={branchFilter}
        aheadBehind={aheadBehind}
        onChange={onBranchFilterChange}
        compact={compact}
      />
      <AuthorFilterMenu
        author={author}
        authors={authors}
        currentAuthor={currentAuthor}
        onChange={onAuthorChange}
        compact={compact}
      />
      <DateFilterMenu value={datePreset} onChange={onDatePresetChange} compact={compact} />
      <PathFilterMenu path={path} paths={paths} onChange={onPathChange} compact={compact} />
      {hasActiveFilters ? (
        <button
          type="button"
          data-testid="log-clear-filters"
          title="Clear Filter"
          aria-label="Clear Filter"
          className={cn(
            'shrink-0 rounded text-[calc(var(--font-size)-1px)] text-accent-blue hover:bg-bg-hover cursor-pointer',
            'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-blue',
            compact ? 'inline-flex h-7 w-7 items-center justify-center' : 'px-1.5 hover:underline',
          )}
          onClick={onClearFilters}
        >
          {compact ? <X size={13} /> : 'Clear Filter'}
        </button>
      ) : null}

      <div data-testid="log-toolbar-spacer" className="min-w-1 flex-1" aria-hidden="true" />

      <span
        data-testid="log-commit-count"
        className="shrink-0 whitespace-nowrap text-[calc(var(--font-size)-2px)] tabular-nums text-text-muted"
      >
        {formatCommitCount(total)}
      </span>
      <RefreshIconButton
        refreshing={loading}
        onRefresh={onRefresh}
        label="Refresh git log"
        size="xs"
        data-testid="log-refresh"
      />
    </div>
  );
}

export const GitLogToolbar = memo(GitLogToolbarComponent);
