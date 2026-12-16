import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import type { GitBranchRef } from '@/shared/types';

import { BranchActionDialogs, type BranchActionDialogState } from '../BranchActionDialogs';

const local = (name: string): GitBranchRef => ({ kind: 'local', name });
const remote = (remoteName: string, name: string): GitBranchRef => ({
  kind: 'remote',
  remote: remoteName,
  name,
});

function makeHandlers(overrides: Record<string, unknown> = {}) {
  return {
    submitNewBranchFrom: vi.fn().mockResolvedValue(true),
    submitRename: vi.fn().mockResolvedValue(true),
    submitDelete: vi.fn().mockResolvedValue('ok'),
    submitCheckoutInNewWorktree: vi.fn().mockResolvedValue(true),
    onMergeBranch: vi.fn(),
    onRebaseBranch: vi.fn(),
    ...overrides,
  };
}

function setup(dialog: BranchActionDialogState | null, overrides: Record<string, unknown> = {}) {
  const handlers = makeHandlers(overrides);
  const onClose = vi.fn();
  render(<BranchActionDialogs dialog={dialog} onClose={onClose} handlers={handlers} />);
  return { handlers, onClose };
}

describe('BranchActionDialogs', () => {
  it('renders nothing when no dialog requested', () => {
    setup(null);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('new-branch-from: trims input, disables submit when blank, shows start ref', async () => {
    const { handlers, onClose } = setup({
      kind: 'new-branch-from',
      branch: remote('origin', 'feature'),
    });
    expect(screen.getByText(/origin\/feature/)).toBeInTheDocument();
    const create = screen.getByRole('button', { name: 'Create Branch' });
    expect(create).toBeDisabled();
    fireEvent.change(screen.getByLabelText('Branch name'), { target: { value: '  feat/x ' } });
    expect(create).toBeEnabled();
    fireEvent.click(create);
    await waitFor(() =>
      expect(handlers.submitNewBranchFrom).toHaveBeenCalledWith(
        remote('origin', 'feature'),
        'feat/x',
      ),
    );
    await waitFor(() => expect(onClose).toHaveBeenCalled());
  });

  it('new-branch-from: Enter submits', async () => {
    const { handlers } = setup({ kind: 'new-branch-from', branch: local('dev') });
    fireEvent.change(screen.getByLabelText('Branch name'), { target: { value: 'feat/y' } });
    fireEvent.submit(screen.getByLabelText('Branch name').form as HTMLFormElement);
    await waitFor(() =>
      expect(handlers.submitNewBranchFrom).toHaveBeenCalledWith(local('dev'), 'feat/y'),
    );
  });

  it('new-branch-from: failed submit keeps dialog open (no onClose)', async () => {
    const { onClose } = setup(
      { kind: 'new-branch-from', branch: local('dev') },
      { submitNewBranchFrom: vi.fn().mockResolvedValue(false) },
    );
    fireEvent.change(screen.getByLabelText('Branch name'), { target: { value: 'feat/z' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create Branch' }));
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('rename: prefilled with current name, requires changed non-blank value', async () => {
    const { handlers, onClose } = setup({ kind: 'rename', branch: local('dev') });
    const renameBtn = screen.getByRole('button', { name: 'Rename Branch' });
    expect(screen.getByLabelText('New branch name')).toHaveValue('dev');
    expect(renameBtn).toBeDisabled();
    fireEvent.change(screen.getByLabelText('New branch name'), { target: { value: 'dev' } });
    expect(renameBtn).toBeDisabled();
    fireEvent.change(screen.getByLabelText('New branch name'), { target: { value: '  develop ' } });
    expect(renameBtn).toBeEnabled();
    fireEvent.click(renameBtn);
    await waitFor(() =>
      expect(handlers.submitRename).toHaveBeenCalledWith(local('dev'), 'develop'),
    );
    await waitFor(() => expect(onClose).toHaveBeenCalled());
  });

  it('delete: phase one confirms, ok closes', async () => {
    const { handlers, onClose } = setup({ kind: 'delete', branch: local('dev') });
    expect(screen.getByText(/Delete branch/)).toBeInTheDocument();
    expect(screen.getByText('dev')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(handlers.submitDelete).toHaveBeenCalledWith(local('dev'), false));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
  });

  it('delete: unmerged switches to force phase, second submit uses force=true', async () => {
    const submitDelete = vi.fn().mockResolvedValueOnce('unmerged').mockResolvedValueOnce('ok');
    const { onClose } = setup({ kind: 'delete', branch: local('dev') }, { submitDelete });
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    expect(await screen.findByText(/尚未合并/)).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Force Delete' }));
    await waitFor(() => expect(submitDelete).toHaveBeenCalledWith(local('dev'), true));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
  });

  it('delete: error keeps dialog open in phase one', async () => {
    const { onClose } = setup(
      { kind: 'delete', branch: local('dev') },
      { submitDelete: vi.fn().mockResolvedValue('error') },
    );
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: 'Force Delete' })).not.toBeInTheDocument();
  });

  it('checkout-worktree: path input, branch shown read-only, submits trimmed path', async () => {
    const { handlers, onClose } = setup({ kind: 'checkout-worktree', branch: local('dev') });
    expect(screen.getByText(/dev/)).toBeInTheDocument();
    const btn = screen.getByRole('button', { name: 'Check Out in New Worktree' });
    expect(btn).toBeDisabled();
    fireEvent.change(screen.getByLabelText('Worktree path'), { target: { value: ' /tmp/wt ' } });
    expect(btn).toBeEnabled();
    fireEvent.click(btn);
    await waitFor(() =>
      expect(handlers.submitCheckoutInNewWorktree).toHaveBeenCalledWith(local('dev'), '/tmp/wt'),
    );
    await waitFor(() => expect(onClose).toHaveBeenCalled());
  });

  it('busy state disables buttons while submit pending', async () => {
    let resolveSubmit: (v: boolean) => void = () => {};
    const pending = new Promise<boolean>((resolve) => {
      resolveSubmit = resolve;
    });
    setup(
      { kind: 'new-branch-from', branch: local('dev') },
      { submitNewBranchFrom: vi.fn().mockReturnValue(pending) },
    );
    fireEvent.change(screen.getByLabelText('Branch name'), { target: { value: 'feat/busy' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create Branch' }));
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Create Branch' })).toBeDisabled(),
    );
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled();
    resolveSubmit(true);
  });
});
