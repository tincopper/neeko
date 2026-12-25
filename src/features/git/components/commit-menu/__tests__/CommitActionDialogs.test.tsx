import { fireEvent, render, screen, act } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import type { CommitEntry } from '@/features/git/types';
import { flushMicrotasks } from '@/testing/async';

import { CommitActionDialogs } from '../CommitActionDialogs';

const commit: CommitEntry = {
  hash: 'a'.repeat(40),
  short_hash: 'aaaaaaa',
  author: 'Alice',
  timestamp: '2026-12-15T00:00:00Z',
  message: 'feat: add menu',
  refs: '',
  parents: [],
};

function setupDialogs(
  dialog: Parameters<typeof CommitActionDialogs>[0]['dialog'],
  overrides: Partial<Parameters<typeof CommitActionDialogs>[0]> = {},
) {
  const props = {
    dialog,
    onClose: vi.fn(),
    onSubmitNewBranch: vi.fn().mockResolvedValue(true),
    onSubmitNewTag: vi.fn().mockResolvedValue(true),
    onSubmitReset: vi.fn().mockResolvedValue(true),
    ...overrides,
  };
  render(<CommitActionDialogs {...props} />);
  return props;
}

describe('CommitActionDialogs', () => {
  it('renders nothing when no dialog is requested', () => {
    setupDialogs(null);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('creates a branch from the trimmed input', async () => {
    const props = setupDialogs({ kind: 'new-branch', commit });

    expect(screen.getByText('New Branch')).toBeInTheDocument();
    const create = screen.getByRole('button', { name: 'Create Branch' });
    expect(create).toBeDisabled();

    fireEvent.change(screen.getByLabelText('Branch name'), {
      target: { value: '  feature/menu  ' },
    });
    expect(create).toBeEnabled();
    fireEvent.click(create);

    await act(async () => {
      await flushMicrotasks();
    });
    expect(props.onSubmitNewBranch).toHaveBeenCalledWith('feature/menu');
  });

  it('creates a tag with name, message and closes via Cancel', async () => {
    const props = setupDialogs({ kind: 'new-tag', commit });

    expect(screen.getByText('New Tag')).toBeInTheDocument();
    const create = screen.getByRole('button', { name: 'Create Tag' });
    expect(create).toBeDisabled();

    fireEvent.change(screen.getByLabelText('Tag name'), { target: { value: ' v1.0.0 ' } });
    fireEvent.change(screen.getByLabelText('Tag message'), { target: { value: 'release' } });
    fireEvent.click(create);

    await act(async () => {
      await flushMicrotasks();
    });
    expect(props.onSubmitNewTag).toHaveBeenCalledWith('v1.0.0', 'release');

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(props.onClose).toHaveBeenCalled();
  });

  it('defaults reset to mixed and submits the chosen mode', async () => {
    const props = setupDialogs({ kind: 'reset', commit });

    expect(screen.getByText('Reset Current Branch to Here')).toBeInTheDocument();
    expect(screen.getByLabelText('Mixed')).toBeChecked();

    fireEvent.click(screen.getByRole('button', { name: 'Reset' }));
    await act(async () => {
      await flushMicrotasks();
    });
    expect(props.onSubmitReset).toHaveBeenCalledWith('mixed');
  });

  it('marks the hard reset as destructive and submits hard when selected', async () => {
    const props = setupDialogs({ kind: 'reset', commit });

    fireEvent.click(screen.getByLabelText('Hard'));
    expect(screen.getByLabelText('Hard')).toBeChecked();

    const reset = screen.getByRole('button', { name: 'Reset' });
    expect(reset).toHaveClass('bg-accent-red');
    fireEvent.click(reset);

    await act(async () => {
      await flushMicrotasks();
    });
    expect(props.onSubmitReset).toHaveBeenCalledWith('hard');
  });
});
