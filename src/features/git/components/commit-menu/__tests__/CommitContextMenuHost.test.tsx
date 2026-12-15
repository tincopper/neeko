import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import type { CommitEntry } from '@/features/git/types';

import { CommitContextMenuHost } from '../CommitContextMenuHost';

const commit: CommitEntry = {
  hash: 'a'.repeat(40),
  short_hash: 'aaaaaaa',
  author: 'Alice',
  timestamp: '2026-12-15T00:00:00Z',
  message: 'feat: add menu',
  refs: '',
  parents: [],
};

function makeController(overrides: Partial<Parameters<typeof CommitContextMenuHost>[0]> = {}) {
  return {
    menu: null,
    items: [],
    openMenu: vi.fn(),
    closeMenu: vi.fn(),
    dialog: null,
    closeDialog: vi.fn(),
    submitNewBranch: vi.fn().mockResolvedValue(true),
    submitNewTag: vi.fn().mockResolvedValue(true),
    submitReset: vi.fn().mockResolvedValue(true),
    ...overrides,
  };
}

describe('CommitContextMenuHost', () => {
  it('renders nothing when the menu is closed', () => {
    render(<CommitContextMenuHost {...makeController()} />);
    expect(screen.queryByTestId('context-menu')).not.toBeInTheDocument();
  });

  it('renders the shared ContextMenu and runs enabled actions', () => {
    const onCopy = vi.fn();
    render(
      <CommitContextMenuHost
        {...makeController({
          menu: { commit, position: { x: 12, y: 34 } },
          items: [
            { label: 'Copy Revision Number', action: onCopy },
            { label: 'Create Patch...', disabled: true },
          ],
        })}
      />,
    );

    expect(screen.getByTestId('context-menu')).toBeInTheDocument();
    fireEvent.click(screen.getByText('Copy Revision Number'));
    expect(onCopy).toHaveBeenCalledTimes(1);

    expect(screen.getByRole('menuitem', { name: 'Create Patch...' })).toHaveAttribute(
      'aria-disabled',
      'true',
    );
  });

  it('renders the action dialog when one is requested', () => {
    render(
      <CommitContextMenuHost {...makeController({ dialog: { kind: 'new-branch', commit } })} />,
    );
    expect(screen.getByText('New Branch')).toBeInTheDocument();
  });
});
