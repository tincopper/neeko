// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';

import type { ContextMenuItem } from '@/shared/components/ContextMenu';
import type { GitBranchRef } from '@/shared/types';

import { buildBranchContextMenuItems, type BranchMenuActions } from '../branchContextMenuItems';

type MenuEntry = Exclude<ContextMenuItem, { separator: true }>;

function entries(items: ContextMenuItem[]): MenuEntry[] {
  return items.filter((item): item is MenuEntry => item.separator !== true);
}

function entry(items: ContextMenuItem[], label: string): MenuEntry {
  const found = entries(items).find((item) => item.label === label);
  if (!found) throw new Error(`menu item not found: ${label}`);
  return found;
}

function disabledLabels(items: ContextMenuItem[]): string[] {
  return entries(items)
    .filter((item) => item.disabled === true)
    .map((item) => item.label);
}

const devBranch: GitBranchRef = { kind: 'local', name: 'dev' };
const mainBranch: GitBranchRef = { kind: 'local', name: 'main' };
const remoteBranch: GitBranchRef = { kind: 'remote', remote: 'origin', name: 'feature' };

function fullActions(): BranchMenuActions & Record<string, ReturnType<typeof vi.fn>> {
  return {
    onCheckoutInNewWorktree: vi.fn(),
    onNewBranchFrom: vi.fn(),
    onPullCurrent: vi.fn(),
    onPushBranch: vi.fn(),
    onMergeBranch: vi.fn(),
    onRebaseBranch: vi.fn(),
    onRenameBranch: vi.fn(),
    onDeleteBranch: vi.fn(),
  };
}

function context(overrides: Partial<Parameters<typeof buildBranchContextMenuItems>[0]> = {}) {
  return {
    branch: devBranch,
    currentBranch: 'main',
    onCheckout: vi.fn(),
    onClose: vi.fn(),
    onCopyName: vi.fn(),
    actions: fullActions(),
    ...overrides,
  };
}

describe('buildBranchContextMenuItems — order & grouping', () => {
  it('renders screenshot order with separators between groups A/B/C/D', () => {
    const items = buildBranchContextMenuItems(context());
    expect(items.map((item) => (item.separator === true ? '---' : item.label))).toEqual([
      'Check Out',
      'Check Out in New Worktree',
      'New Branch from This Branch...',
      'Compare with Current Branch',
      '---',
      'Pull',
      'Push',
      '---',
      'Merge into Current Branch',
      'Rebase Current Branch onto This Branch',
      '---',
      'Rename Branch...',
      'Copy Branch Name',
      'Delete Branch',
    ]);
  });
});

describe('buildBranchContextMenuItems — non-current local branch, full actions', () => {
  it('enables everything except Compare and Pull', () => {
    const items = buildBranchContextMenuItems(context());
    expect(entry(items, 'Check Out').disabled).toBeFalsy();
    expect(disabledLabels(items)).toEqual(['Compare with Current Branch', 'Pull']);
  });

  it('Check Out calls onCheckout + onClose', () => {
    const ctx = context();
    entry(buildBranchContextMenuItems(ctx), 'Check Out').action?.();
    expect(ctx.onCheckout).toHaveBeenCalledWith(devBranch);
    expect(ctx.onClose).toHaveBeenCalledTimes(1);
  });

  it('worktree / new-branch-from / rename / delete invoke their callbacks with branch', () => {
    const actions = fullActions();
    const items = buildBranchContextMenuItems(context({ actions }));
    entry(items, 'Check Out in New Worktree').action?.();
    entry(items, 'New Branch from This Branch...').action?.();
    entry(items, 'Rename Branch...').action?.();
    entry(items, 'Delete Branch').action?.();
    expect(actions.onCheckoutInNewWorktree).toHaveBeenCalledWith(devBranch);
    expect(actions.onNewBranchFrom).toHaveBeenCalledWith(devBranch);
    expect(actions.onRenameBranch).toHaveBeenCalledWith(devBranch);
    expect(actions.onDeleteBranch).toHaveBeenCalledWith(devBranch);
  });

  it('Push / Merge / Rebase invoke callbacks with branch', () => {
    const actions = fullActions();
    const items = buildBranchContextMenuItems(context({ actions }));
    entry(items, 'Push').action?.();
    entry(items, 'Merge into Current Branch').action?.();
    entry(items, 'Rebase Current Branch onto This Branch').action?.();
    expect(actions.onPushBranch).toHaveBeenCalledWith(devBranch);
    expect(actions.onMergeBranch).toHaveBeenCalledWith(devBranch);
    expect(actions.onRebaseBranch).toHaveBeenCalledWith(devBranch);
  });

  it('Copy Branch Name copies branchRefLabel', () => {
    const ctx = context();
    entry(buildBranchContextMenuItems(ctx), 'Copy Branch Name').action?.();
    expect(ctx.onCopyName).toHaveBeenCalledWith('dev');
  });

  it('Compare is always disabled and actionless', () => {
    const item = entry(buildBranchContextMenuItems(context()), 'Compare with Current Branch');
    expect(item.disabled).toBe(true);
    expect('action' in item).toBe(false);
  });
});

describe('buildBranchContextMenuItems — current branch row', () => {
  it('disables Check Out / Worktree / Merge / Rebase / Delete / Pull-without-host, enables Pull/Push/New/Rename/Copy', () => {
    const items = buildBranchContextMenuItems(context({ branch: mainBranch }));
    expect(disabledLabels(items)).toEqual([
      'Check Out',
      'Check Out in New Worktree',
      'Compare with Current Branch',
      'Merge into Current Branch',
      'Rebase Current Branch onto This Branch',
      'Delete Branch',
    ]);
    // Pull & Push enabled on current local with host actions
    expect(entry(items, 'Pull').disabled).toBeFalsy();
    expect(entry(items, 'Push').disabled).toBeFalsy();
    for (const item of entries(items)) {
      if (item.disabled === true) expect('action' in item).toBe(false);
    }
  });

  it('Pull invokes onPullCurrent', () => {
    const actions = fullActions();
    const items = buildBranchContextMenuItems(context({ branch: mainBranch, actions }));
    entry(items, 'Pull').action?.();
    expect(actions.onPullCurrent).toHaveBeenCalledTimes(1);
  });
});

describe('buildBranchContextMenuItems — remote branch row', () => {
  it('enables Check Out/New-from/Merge/Rebase/Copy; disables Worktree/Pull/Push/Rename/Delete', () => {
    const items = buildBranchContextMenuItems(context({ branch: remoteBranch }));
    expect(disabledLabels(items)).toEqual([
      'Check Out in New Worktree',
      'Compare with Current Branch',
      'Pull',
      'Push',
      'Rename Branch...',
      'Delete Branch',
    ]);
    expect(entry(items, 'Check Out').disabled).toBeFalsy();
    expect(entry(items, 'Merge into Current Branch').disabled).toBeFalsy();
  });

  it('Copy copies remote label origin/feature', () => {
    const ctx = context({ branch: remoteBranch });
    entry(buildBranchContextMenuItems(ctx), 'Copy Branch Name').action?.();
    expect(ctx.onCopyName).toHaveBeenCalledWith('origin/feature');
  });
});

describe('buildBranchContextMenuItems — detached HEAD (empty currentBranch)', () => {
  it('disables Merge/Rebase; Pull disabled; others per kind', () => {
    const items = buildBranchContextMenuItems(context({ currentBranch: '' }));
    expect(entry(items, 'Merge into Current Branch').disabled).toBe(true);
    expect(entry(items, 'Rebase Current Branch onto This Branch').disabled).toBe(true);
    expect(entry(items, 'Pull').disabled).toBe(true);
    expect(entry(items, 'Check Out').disabled).toBeFalsy();
  });
});

describe('buildBranchContextMenuItems — absent host actions degrade to Checkout/Copy only', () => {
  it('no actions: only Check Out and Copy Branch Name enabled (non-current local)', () => {
    const items = buildBranchContextMenuItems(context({ actions: undefined }));
    expect(disabledLabels(items)).toEqual([
      'Check Out in New Worktree',
      'New Branch from This Branch...',
      'Compare with Current Branch',
      'Pull',
      'Push',
      'Merge into Current Branch',
      'Rebase Current Branch onto This Branch',
      'Rename Branch...',
      'Delete Branch',
    ]);
    expect(entry(items, 'Check Out').disabled).toBeFalsy();
    expect(entry(items, 'Copy Branch Name').disabled).toBeFalsy();
  });

  it('partial actions: only provided callbacks enabled', () => {
    const actions: BranchMenuActions = { onMergeBranch: vi.fn() };
    const items = buildBranchContextMenuItems(context({ actions }));
    expect(entry(items, 'Merge into Current Branch').disabled).toBeFalsy();
    expect(entry(items, 'Rebase Current Branch onto This Branch').disabled).toBe(true);
    expect(entry(items, 'Rename Branch...').disabled).toBe(true);
  });

  it('onPullCurrent absent disables Pull even on current branch (status-bar host)', () => {
    const actions = fullActions();
    const { onPullCurrent: _drop, ...rest } = actions;
    void _drop;
    const items = buildBranchContextMenuItems(context({ branch: mainBranch, actions: rest }));
    expect(entry(items, 'Pull').disabled).toBe(true);
  });
});
