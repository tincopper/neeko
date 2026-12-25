import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { ContextMenuItem } from '@/shared/components/ContextMenu';
import type { GitBranchRef } from '@/shared/types';
import type { ProjectCommands } from '@/shared/types/activeProject';
import type { ProjectId } from '@/shared/utils/workspaceRef';
import { flushMicrotasks } from '@/testing/async';

const mocks = vi.hoisted(() => ({
  notify: vi.fn(),
  createWorktree: vi.fn(),
  copyToClipboard: vi.fn(),
}));

vi.mock('@/shared/store/notificationStore', () => ({
  notify: mocks.notify,
}));
vi.mock('@/features/git/api/gitApi', () => ({
  createWorktree: mocks.createWorktree,
}));
vi.mock('@/shared/hooks/useCopyToClipboard', () => ({
  useCopyToClipboard: () => mocks.copyToClipboard,
}));

import { useBranchContextMenu, type BranchContextMenuController } from '../useBranchContextMenu';

const local = (name: string): GitBranchRef => ({ kind: 'local', name });
const remote = (remoteName: string, name: string): GitBranchRef => ({
  kind: 'remote',
  remote: remoteName,
  name,
});

function makeCommands(overrides: Record<string, unknown> = {}) {
  return {
    checkoutBranch: vi.fn().mockResolvedValue(undefined),
    createBranch: vi.fn().mockResolvedValue(undefined),
    renameBranch: vi.fn().mockResolvedValue(undefined),
    deleteBranch: vi.fn().mockResolvedValue(undefined),
    mergeBranch: vi.fn().mockResolvedValue(undefined),
    rebaseBranch: vi.fn().mockResolvedValue(undefined),
    ...overrides,
  } as unknown as ProjectCommands;
}

function setup(overrides: Record<string, unknown> = {}) {
  const commands = (overrides.commands as ProjectCommands | null | undefined) ?? makeCommands();
  const props = {
    commands,
    projectId: 'p1' as ProjectId,
    currentBranch: 'main',
    onRefresh: vi.fn().mockResolvedValue(undefined),
    ...overrides,
  };
  const view = renderHook(() => useBranchContextMenu(props));
  return { view, props, commands };
}

type MenuEntry = Exclude<ContextMenuItem, { separator: true }>;
type View = { result: { current: BranchContextMenuController } };

function item(items: ContextMenuItem[], label: string): MenuEntry {
  const found = items.find(
    (entry): entry is MenuEntry => entry.separator !== true && entry.label === label,
  );
  if (!found) throw new Error(`menu item not found: ${label}`);
  return found;
}

function disabledLabels(items: ContextMenuItem[]): string[] {
  return items
    .filter((entry): entry is MenuEntry => entry.separator !== true)
    .filter((entry) => entry.disabled === true)
    .map((entry) => entry.label);
}

function openMenuFor(view: View, branch: GitBranchRef): void {
  act(() => {
    view.result.current.openMenu(branch, { x: 10, y: 20 });
  });
}

async function clickItem(view: View, label: string): Promise<void> {
  const target = item(view.result.current.items, label);
  if (target.disabled) throw new Error(`${label} is disabled`);
  await act(async () => {
    target.action();
  });
}

beforeEach(() => {
  mocks.notify.mockReset();
  mocks.createWorktree.mockReset().mockResolvedValue(undefined);
  mocks.copyToClipboard.mockReset().mockResolvedValue(true);
});

describe('useBranchContextMenu', () => {
  it('starts with no menu, no dialog and empty items', () => {
    const { view } = setup();
    expect(view.result.current.menu).toBeNull();
    expect(view.result.current.dialog).toBeNull();
    expect(view.result.current.items).toEqual([]);
    expect(view.result.current.handlers).not.toBeNull();
  });

  it('opens at the anchor and closes via closeMenu', () => {
    const { view } = setup();
    openMenuFor(view, local('dev'));
    expect(view.result.current.menu).toEqual({
      branch: local('dev'),
      position: { x: 10, y: 20 },
    });
    expect(view.result.current.items.length).toBeGreaterThan(0);
    act(() => view.result.current.closeMenu());
    expect(view.result.current.menu).toBeNull();
    expect(view.result.current.items).toEqual([]);
  });

  it('non-current local: Pull/Push/Compare disabled, write items enabled (no push/pull host)', () => {
    const { view } = setup();
    openMenuFor(view, local('dev'));
    expect(disabledLabels(view.result.current.items)).toEqual([
      'Compare with Current Branch',
      'Pull',
      'Push',
    ]);
    expect(item(view.result.current.items, 'Check Out').disabled).toBeFalsy();
    expect(item(view.result.current.items, 'Merge into Current Branch').disabled).toBeFalsy();
    expect(item(view.result.current.items, 'Rename Branch...').disabled).toBeFalsy();
  });

  it('checks out via commands, refreshes and closes the menu', async () => {
    const { view, commands, props } = setup();
    openMenuFor(view, local('dev'));
    await clickItem(view, 'Check Out');
    await act(async () => {
      await flushMicrotasks();
    });
    expect(commands.checkoutBranch).toHaveBeenCalledWith(local('dev'));
    await act(async () => {
      await flushMicrotasks();
    });
    expect(props.onRefresh).toHaveBeenCalledTimes(1);
    expect(view.result.current.menu).toBeNull();
  });

  it('checkout failure notifies and does not refresh', async () => {
    const commands = makeCommands({
      checkoutBranch: vi.fn().mockRejectedValue('checkout conflict'),
    });
    const { view, props } = setup({ commands });
    openMenuFor(view, local('dev'));
    await clickItem(view, 'Check Out');
    await act(async () => {
      await flushMicrotasks();
    });
    expect(mocks.notify).toHaveBeenCalledWith('checkout conflict', 'error');
    expect(props.onRefresh).not.toHaveBeenCalled();
  });

  it('New Branch item opens the new-branch-from dialog and closes the menu', async () => {
    const { view } = setup();
    openMenuFor(view, remote('origin', 'feature'));
    await clickItem(view, 'New Branch from This Branch...');
    expect(view.result.current.dialog).toEqual({
      kind: 'new-branch-from',
      branch: remote('origin', 'feature'),
    });
    expect(view.result.current.menu).toBeNull();
    act(() => view.result.current.closeDialog());
    expect(view.result.current.dialog).toBeNull();
  });

  it('commands=null: handlers null and only Copy enabled (Checkout disabled too)', () => {
    const { view } = setup({ commands: null });
    openMenuFor(view, local('dev'));
    expect(view.result.current.handlers).toBeNull();
    expect(item(view.result.current.items, 'Check Out').disabled).toBe(true);
    expect(item(view.result.current.items, 'Copy Branch Name').disabled).toBeFalsy();
    expect(item(view.result.current.items, 'Merge into Current Branch').disabled).toBe(true);
    expect(item(view.result.current.items, 'Rename Branch...').disabled).toBe(true);
  });

  it('Copy Branch Name copies the branch label', async () => {
    const { view } = setup();
    openMenuFor(view, remote('origin', 'feature'));
    await clickItem(view, 'Copy Branch Name');
    expect(mocks.copyToClipboard).toHaveBeenCalledWith('origin/feature', 'branch name');
  });
});
