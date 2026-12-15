import { fireEvent, render, screen } from '@testing-library/react';
import { beforeAll, describe, expect, it, vi } from 'vitest';

import type { CommitEntry } from '@/features/git/types';

import { CommitRowsList, type CommitRowsListProps } from '../CommitRowsList';

beforeAll(() => {
  class IntersectionObserverStub {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  globalThis.IntersectionObserver =
    IntersectionObserverStub as unknown as typeof IntersectionObserver;
});

function commit(hash: string, message = `feat: ${hash}`): CommitEntry {
  return {
    hash,
    short_hash: hash.slice(0, 7),
    author: 'Alice',
    timestamp: '2026-12-15T10:00:00Z',
    message,
    refs: '',
    refs_list: [],
    parents: [],
  };
}

const COMMITS = [commit('aaaaaaa'), commit('bbbbbbb'), commit('ccccccc')];

function setup(overrides: Partial<CommitRowsListProps> = {}) {
  const props: CommitRowsListProps = {
    commits: COMMITS,
    selectedHash: 'aaaaaaa',
    loading: false,
    loadingMore: false,
    hasMore: false,
    error: null,
    hasActiveFilters: false,
    focusZone: 'commits',
    onSelectCommit: vi.fn(),
    onLoadMore: vi.fn(),
    onRetry: vi.fn(),
    onClearFilters: vi.fn(),
    listResetKey: 'k',
    ...overrides,
  };
  const utils = render(<CommitRowsList {...props} />);
  return { props, ...utils };
}

describe('CommitRowsList', () => {
  it('renders single-line rows with the graph overlay and selects on click', () => {
    const { props } = setup();
    const row = screen.getByTestId('commit-row-bbbbbbb');
    expect(row).toBeInTheDocument();
    expect(row).toHaveTextContent('feat: bbbbbbb');
    expect(screen.getByTestId('commit-graph')).toBeInTheDocument();
    expect(screen.getByTestId('commit-row-aaaaaaa')).toHaveAttribute('aria-selected', 'true');

    fireEvent.click(row);
    expect(props.onSelectCommit).toHaveBeenCalledWith('bbbbbbb');
  });

  it('shows skeleton while loading the first page', () => {
    setup({ commits: [], loading: true });
    expect(screen.getByTestId('commit-rows-loading')).toBeInTheDocument();
  });

  it('shows error state with retry', () => {
    const { props } = setup({ commits: [], error: 'boom' });
    expect(screen.getByTestId('commit-rows-error')).toHaveTextContent('boom');
    fireEvent.click(screen.getByTestId('commit-rows-retry'));
    expect(props.onRetry).toHaveBeenCalledTimes(1);
  });

  it('shows empty state and clear filters only when filters are active', () => {
    const { props, rerender } = setup({ commits: [] });
    expect(screen.getByTestId('commit-rows-empty')).toHaveTextContent('No commits');
    expect(screen.queryByTestId('commit-rows-clear-filters')).not.toBeInTheDocument();

    rerender(<CommitRowsList {...props} commits={[]} hasActiveFilters />);
    expect(screen.getByTestId('commit-rows-empty')).toHaveTextContent('No matching commits');
    fireEvent.click(screen.getByTestId('commit-rows-clear-filters'));
    expect(props.onClearFilters).toHaveBeenCalledTimes(1);
  });

  it('renders the loading-more sentinel when hasMore is true', () => {
    setup({ hasMore: true, loadingMore: true });
    expect(screen.getByTestId('commit-rows-list')).toHaveTextContent('Loading more…');
  });

  it('right-click selects an unselected row and reports the pointer position with the commit', () => {
    const onCommitContextMenu = vi.fn();
    const { props } = setup({ onCommitContextMenu, selectedHash: 'aaaaaaa' });

    fireEvent.contextMenu(screen.getByTestId('commit-row-bbbbbbb'), {
      clientX: 120,
      clientY: 40,
    });

    expect(props.onSelectCommit).toHaveBeenCalledWith('bbbbbbb');
    expect(onCommitContextMenu).toHaveBeenCalledWith({ x: 120, y: 40 }, COMMITS[1]);
  });

  it('right-click on the already selected row does not re-select it', () => {
    const onCommitContextMenu = vi.fn();
    const { props } = setup({ onCommitContextMenu, selectedHash: 'aaaaaaa' });

    fireEvent.contextMenu(screen.getByTestId('commit-row-aaaaaaa'), {
      clientX: 1,
      clientY: 2,
    });

    expect(props.onSelectCommit).not.toHaveBeenCalled();
    expect(onCommitContextMenu).toHaveBeenCalledWith({ x: 1, y: 2 }, COMMITS[0]);
  });
});
