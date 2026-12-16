import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import type { GitRefTree } from '@/features/git/types';

import { GitLogRefSidebar } from '../GitLogRefSidebar';

const TREE: GitRefTree = {
  current_branch: 'main',
  locals: [
    { name: 'main', kind: 'local', target_hash: 'a' },
    { name: 'feature/x', kind: 'local', target_hash: 'b' },
    { name: 'fix/bug', kind: 'local', target_hash: 'c' },
  ],
  remotes: [{ name: 'origin/main', kind: 'remote', target_hash: 'a' }],
  tags: [{ name: 'v1.0.0', kind: 'tag', target_hash: 'd' }],
};

function setup(overrides: Partial<Parameters<typeof GitLogRefSidebar>[0]> = {}) {
  const props = {
    tree: TREE,
    loading: false,
    error: null,
    revision: null,
    headSelected: false,
    aheadBehind: { ahead: 2, behind: 1 },
    onSelectRef: vi.fn(),
    onSelectHead: vi.fn(),
    ...overrides,
  };
  const utils = render(<GitLogRefSidebar {...props} />);
  return { props, ...utils };
}

describe('GitLogRefSidebar', () => {
  it('shows HEAD option selected and collapsed groups by default', () => {
    const { props } = setup({ headSelected: true });
    expect(screen.getByTestId('ref-sidebar-search')).toHaveAttribute(
      'placeholder',
      'Branch or tag',
    );
    const head = screen.getByTestId('ref-row-head');
    expect(head).toHaveTextContent('HEAD (Current Branch)');
    expect(head).toHaveAttribute('aria-selected', 'true');
    expect(head).toHaveClass('bg-accent-blue');
    fireEvent.click(head);
    expect(props.onSelectHead).toHaveBeenCalledTimes(1);

    expect(screen.getByTestId('ref-group-locals')).toHaveTextContent('Local');
    expect(screen.getByTestId('ref-group-locals')).toHaveAttribute('aria-expanded', 'false');
    expect(screen.getByTestId('ref-group-remotes')).toHaveTextContent('Remote');
    expect(screen.getByTestId('ref-group-tags')).toHaveTextContent('Tags');
    expect(screen.queryByTestId('ref-row-main')).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId('ref-group-locals'));
    expect(screen.getByTestId('current-branch-check')).toBeInTheDocument();
    expect(screen.getByTestId('ref-row-main')).toHaveTextContent('↑2');
    expect(screen.getByTestId('ref-row-main')).toHaveTextContent('↓1');
  });

  it('indents group items and uses distinct icons for local/remote/tag/folder', () => {
    setup();
    fireEvent.click(screen.getByTestId('ref-group-locals'));
    expect(screen.getByTestId('ref-row-main')).toHaveStyle({ paddingLeft: '22px' });
    expect(screen.getByTestId('ref-row-feature/x')).toHaveStyle({ paddingLeft: '36px' });
    expect(screen.getByTestId('ref-row-main-icon')).toHaveAttribute('data-icon-kind', 'local');
    expect(screen.getByTestId('ref-folder-feature-icon')).toHaveAttribute(
      'data-icon-kind',
      'folder',
    );
    fireEvent.click(screen.getByTestId('ref-group-remotes'));
    expect(screen.getByTestId('ref-folder-origin')).toBeInTheDocument();
    expect(screen.getByTestId('ref-row-origin/main')).toHaveStyle({ paddingLeft: '36px' });
    expect(screen.getByTestId('ref-row-origin/main-icon')).toHaveAttribute(
      'data-icon-kind',
      'remote',
    );
    fireEvent.click(screen.getByTestId('ref-group-tags'));
    expect(screen.getByTestId('ref-row-v1.0.0')).toHaveStyle({ paddingLeft: '22px' });
    expect(screen.getByTestId('ref-row-v1.0.0-icon')).toHaveAttribute('data-icon-kind', 'tag');
  });

  it('collapses folders and expands groups on click', () => {
    setup();
    expect(screen.queryByTestId('ref-row-feature/x')).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId('ref-group-locals'));
    expect(screen.getByTestId('ref-row-feature/x')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('ref-folder-feature'));
    expect(screen.queryByTestId('ref-row-feature/x')).not.toBeInTheDocument();

    expect(screen.queryByTestId('ref-row-origin/main')).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId('ref-group-remotes'));
    expect(screen.getByTestId('ref-row-origin/main')).toBeInTheDocument();
  });

  it('filters the tree case-insensitively and shows an empty state', () => {
    setup();
    fireEvent.change(screen.getByTestId('ref-sidebar-search'), { target: { value: 'BUG' } });
    expect(screen.getByTestId('ref-row-fix/bug')).toBeInTheDocument();
    expect(screen.queryByTestId('ref-row-main')).not.toBeInTheDocument();

    fireEvent.change(screen.getByTestId('ref-sidebar-search'), { target: { value: 'zzz' } });
    expect(screen.getByTestId('ref-sidebar-empty')).toHaveTextContent(
      'No matching branches or tags',
    );
  });

  it('clicking a branch calls onSelectRef with the entry', () => {
    const { props } = setup();
    fireEvent.click(screen.getByTestId('ref-group-locals'));
    fireEvent.click(screen.getByTestId('ref-row-feature/x'));
    expect(props.onSelectRef).toHaveBeenCalledWith(TREE.locals[1]);
  });

  it('right-clicking a local branch fires onBranchContextMenu with the converted ref and does not select it', () => {
    const onBranchContextMenu = vi.fn();
    const { props } = setup({ onBranchContextMenu });
    fireEvent.click(screen.getByTestId('ref-group-locals'));
    fireEvent.contextMenu(screen.getByTestId('ref-row-feature/x'), { clientX: 40, clientY: 50 });
    expect(onBranchContextMenu).toHaveBeenCalledWith(
      { kind: 'local', name: 'feature/x' },
      { x: 40, y: 50 },
    );
    expect(props.onSelectRef).not.toHaveBeenCalled();
  });

  it('right-clicking a remote branch converts origin/<name> at the first slash', () => {
    const onBranchContextMenu = vi.fn();
    const { props } = setup({ onBranchContextMenu });
    fireEvent.click(screen.getByTestId('ref-group-remotes'));
    fireEvent.contextMenu(screen.getByTestId('ref-row-origin/main'), { clientX: 10, clientY: 20 });
    expect(onBranchContextMenu).toHaveBeenCalledWith(
      { kind: 'remote', remote: 'origin', name: 'main' },
      { x: 10, y: 20 },
    );
    expect(props.onSelectRef).not.toHaveBeenCalled();
  });

  it('right-clicking a tag row fires no branch context menu', () => {
    const onBranchContextMenu = vi.fn();
    const { props } = setup({ onBranchContextMenu });
    fireEvent.click(screen.getByTestId('ref-group-tags'));
    fireEvent.contextMenu(screen.getByTestId('ref-row-v1.0.0'), { clientX: 10, clientY: 20 });
    expect(onBranchContextMenu).not.toHaveBeenCalled();
    expect(props.onSelectRef).not.toHaveBeenCalled();
  });

  it('right-clicking the HEAD row opens no branch menu and does not select head', () => {
    const onBranchContextMenu = vi.fn();
    const { props } = setup({ onBranchContextMenu });
    fireEvent.contextMenu(screen.getByTestId('ref-row-head'), { clientX: 10, clientY: 20 });
    expect(onBranchContextMenu).not.toHaveBeenCalled();
    expect(props.onSelectHead).not.toHaveBeenCalled();
    expect(props.onSelectRef).not.toHaveBeenCalled();
  });

  it('right-clicking a folder row opens no branch menu and does not select a ref', () => {
    const onBranchContextMenu = vi.fn();
    const { props } = setup({ onBranchContextMenu });
    fireEvent.click(screen.getByTestId('ref-group-locals'));
    fireEvent.contextMenu(screen.getByTestId('ref-folder-feature'), { clientX: 10, clientY: 20 });
    expect(onBranchContextMenu).not.toHaveBeenCalled();
    expect(props.onSelectRef).not.toHaveBeenCalled();
  });

  it('highlights the clicked revision', () => {
    setup({ revision: 'v1.0.0' });
    fireEvent.click(screen.getByTestId('ref-group-tags'));
    expect(screen.getByTestId('ref-row-v1.0.0')).toHaveAttribute('aria-selected', 'true');
  });
});
