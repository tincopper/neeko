import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { GitRefTree } from '@/features/git/types';

const measured = vi.hoisted(() => ({ width: 0 }));

vi.mock('@/shared/hooks', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/shared/hooks')>();
  return {
    ...actual,
    useMeasure: () => ({ containerRef: () => {}, node: null, height: 0, width: measured.width }),
  };
});

import { GitLogToolbar, type GitLogToolbarProps } from '../GitLogToolbar';

const TREE: GitRefTree = {
  current_branch: 'main',
  locals: [
    { name: 'main', kind: 'local', target_hash: 'a', upstream: 'origin/main' },
    { name: 'feature/x', kind: 'local', target_hash: 'b', upstream: null },
  ],
  remotes: [{ name: 'origin/main', kind: 'remote', target_hash: 'a', upstream: null }],
  tags: [{ name: 'v1.0.0', kind: 'tag', target_hash: 'c', upstream: null }],
};

function setup(overrides: Partial<GitLogToolbarProps> = {}) {
  const props: GitLogToolbarProps = {
    searchInput: '',
    onSearchInputChange: vi.fn(),
    searchInputRef: { current: null },
    tree: TREE,
    branchFilter: { kind: 'all' },
    onBranchFilterChange: vi.fn(),
    aheadBehind: { ahead: 3, behind: 1 },
    author: null,
    authors: ['Alice', 'Bob'],
    currentAuthor: 'Alice',
    onAuthorChange: vi.fn(),
    datePreset: 'all',
    onDatePresetChange: vi.fn(),
    path: null,
    paths: ['docs', 'src'],
    onPathChange: vi.fn(),
    total: 12,
    loading: false,
    onRefresh: vi.fn(),
    hasActiveFilters: false,
    onClearFilters: vi.fn(),
    ...overrides,
  };
  const utils = render(<GitLogToolbar {...props} />);
  return { props, ...utils };
}

describe('GitLogToolbar', () => {
  beforeEach(() => {
    measured.width = 0;
  });

  it('renders search placeholder, filter triggers, count and refresh', () => {
    const { props } = setup();
    const input = screen.getByTestId('log-search-input');
    expect(input).toHaveAttribute('placeholder', 'Filter by message or commit hash (⌘F)');
    expect(screen.getByTestId('log-filter-branch')).toHaveTextContent('Branch All');
    expect(screen.getByTestId('log-filter-author')).toHaveTextContent('Author All');
    expect(screen.getByTestId('log-filter-date')).toHaveTextContent('Date All');
    expect(screen.getByTestId('log-filter-path')).toHaveTextContent('Path All');
    expect(screen.getByTestId('log-commit-count')).toHaveTextContent('12 commits');

    fireEvent.change(input, { target: { value: 'fix' } });
    expect(props.onSearchInputChange).toHaveBeenLastCalledWith('fix');

    fireEvent.click(screen.getByLabelText('Refresh git log'));
    expect(props.onRefresh).toHaveBeenCalledTimes(1);
  });

  it('shows clear button and Esc clears the search', () => {
    const { props } = setup({ searchInput: 'fix' });
    fireEvent.click(screen.getByTestId('log-search-clear'));
    expect(props.onSearchInputChange).toHaveBeenLastCalledWith('');

    fireEvent.keyDown(screen.getByTestId('log-search-input'), { key: 'Escape' });
    expect(props.onSearchInputChange).toHaveBeenLastCalledWith('');
  });

  it('keeps the search box fixed-width and lets the right spacer absorb width changes', () => {
    setup();
    expect(screen.getByTestId('log-search-wrap')).toHaveClass('flex-[0_1_220px]', 'min-w-[120px]');
    const spacer = screen.getByTestId('log-toolbar-spacer');
    expect(spacer).toHaveClass('flex-1');
  });

  it('collapses filter triggers to icon-only (compact) when the toolbar is narrow', () => {
    measured.width = 480;
    setup({ hasActiveFilters: true });
    expect(screen.getByTestId('log-search-wrap')).toHaveClass('flex-[0_1_150px]', 'min-w-[80px]');
    for (const id of [
      'log-filter-branch',
      'log-filter-author',
      'log-filter-date',
      'log-filter-path',
    ]) {
      const trigger = screen.getByTestId(id);
      expect(trigger).not.toHaveTextContent(/Branch|Author|Date|Path/);
      expect(trigger).toHaveAttribute(
        'aria-label',
        expect.stringMatching(/Branch|Author|Date|Path/),
      );
    }
    const clear = screen.getByTestId('log-clear-filters');
    expect(clear).toHaveAttribute('aria-label', 'Clear Filter');
    expect(clear).not.toHaveTextContent('Clear Filter');
  });

  it('shows Clear Filter only when filters are active', () => {
    const { props, rerender } = setup();
    expect(screen.queryByTestId('log-clear-filters')).not.toBeInTheDocument();
    rerender(<GitLogToolbar {...props} hasActiveFilters />);
    fireEvent.click(screen.getByTestId('log-clear-filters'));
    expect(props.onClearFilters).toHaveBeenCalledTimes(1);
  });

  it('shows 500+ commits at the cap', () => {
    setup({ total: 700 });
    expect(screen.getByTestId('log-commit-count')).toHaveTextContent('500+ commits');
  });

  it('branch menu has scope options, searchable grouped branches, check and ahead/behind + upstream', () => {
    const { props } = setup();
    fireEvent.click(screen.getByTestId('log-filter-branch'));

    const search = screen.getByTestId('branch-filter-search');
    expect(search).toHaveAttribute('placeholder', 'Search branches by name');
    expect(screen.getByTestId('branch-filter-all')).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByTestId('branch-filter-local-scope')).toHaveTextContent('Local Branches');
    expect(screen.getByTestId('branch-filter-remote-scope')).toHaveTextContent('Remote Branches');
    expect(screen.getByTestId('branch-filter-group-local')).toHaveTextContent('Local');
    expect(screen.getByTestId('branch-filter-group-local')).toHaveTextContent('2');
    expect(screen.getByTestId('branch-filter-group-remote')).toHaveTextContent('Remote');
    const current = screen.getByTestId('branch-filter-local-main');
    expect(current).toHaveAttribute('aria-selected', 'true');
    expect(current).toHaveTextContent('↑3');
    expect(current).toHaveTextContent('↓1');
    expect(current).toHaveTextContent('origin/main');
    expect(screen.getByTestId('branch-filter-folder-origin')).toBeInTheDocument();
    expect(screen.getByTestId('branch-filter-remote-origin/main')).toHaveTextContent('main');
    fireEvent.click(screen.getByTestId('branch-filter-folder-origin'));
    expect(screen.queryByTestId('branch-filter-remote-origin/main')).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId('branch-filter-folder-origin'));
    expect(screen.getByTestId('branch-filter-remote-origin/main')).toBeInTheDocument();

    fireEvent.change(search, { target: { value: 'feature' } });
    expect(screen.queryByTestId('branch-filter-local-main')).not.toBeInTheDocument();
    expect(screen.getByTestId('branch-filter-local-feature/x')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('branch-filter-local-scope'));
    expect(props.onBranchFilterChange).toHaveBeenLastCalledWith({ kind: 'local' });
  });

  it('HEAD (Current Branch) option is checked by default and selecting it emits head', () => {
    const { props } = setup({ branchFilter: { kind: 'head' } });
    expect(screen.getByTestId('log-filter-branch')).toHaveTextContent('Branch HEAD');
    fireEvent.click(screen.getByTestId('log-filter-branch'));
    const headOption = screen.getByTestId('branch-filter-head');
    expect(headOption).toHaveTextContent('HEAD (Current Branch)');
    expect(headOption).toHaveAttribute('aria-selected', 'true');
    fireEvent.click(screen.getByTestId('branch-filter-all'));
    expect(props.onBranchFilterChange).toHaveBeenLastCalledWith({ kind: 'all' });
  });

  it('clicking a branch emits a ref filter', () => {
    const { props } = setup();
    fireEvent.click(screen.getByTestId('log-filter-branch'));
    fireEvent.click(screen.getByTestId('branch-filter-local-feature/x'));
    expect(props.onBranchFilterChange).toHaveBeenLastCalledWith({
      kind: 'ref',
      name: 'feature/x',
      refKind: 'local',
    });
    fireEvent.click(screen.getByTestId('log-filter-branch'));
    fireEvent.click(screen.getByTestId('branch-filter-remote-origin/main'));
    expect(props.onBranchFilterChange).toHaveBeenLastCalledWith({
      kind: 'ref',
      name: 'origin/main',
      refKind: 'remote',
    });
  });

  it('author menu lists All Authors, Me and authors', () => {
    const { props } = setup();
    fireEvent.click(screen.getByTestId('log-filter-author'));
    expect(screen.getByTestId('author-filter-all')).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByTestId('author-filter-me')).toHaveTextContent('Me');
    fireEvent.click(screen.getByTestId('author-filter-me'));
    expect(props.onAuthorChange).toHaveBeenLastCalledWith('Alice');

    fireEvent.click(screen.getByTestId('log-filter-author'));
    fireEvent.click(screen.getByTestId('author-filter-Bob'));
    expect(props.onAuthorChange).toHaveBeenLastCalledWith('Bob');

    fireEvent.click(screen.getByTestId('log-filter-author'));
    fireEvent.click(screen.getByTestId('author-filter-all'));
    expect(props.onAuthorChange).toHaveBeenLastCalledWith(null);
  });

  it('date menu lists All Dates and the preset ranges', () => {
    const { props } = setup();
    fireEvent.click(screen.getByTestId('log-filter-date'));
    expect(screen.getByTestId('date-filter-all')).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByTestId('date-filter-24h')).toHaveTextContent('Last 24 Hours');
    expect(screen.getByTestId('date-filter-7d')).toHaveTextContent('Last 7 Days');
    expect(screen.getByTestId('date-filter-30d')).toHaveTextContent('Last 30 Days');
    fireEvent.click(screen.getByTestId('date-filter-1y'));
    expect(props.onDatePresetChange).toHaveBeenLastCalledWith('1y');
  });

  it('path menu lists All Paths and repository directories', () => {
    const { props } = setup();
    fireEvent.click(screen.getByTestId('log-filter-path'));
    expect(screen.getByTestId('path-filter-all')).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByTestId('path-filter-docs')).toHaveTextContent('docs');
    expect(screen.getByTestId('path-filter-src')).toHaveTextContent('src');
    fireEvent.click(screen.getByTestId('path-filter-src'));
    expect(props.onPathChange).toHaveBeenLastCalledWith('src');
  });
});
