import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { CommitEntry } from '@/features/git/types';
import type { ContextMenuItem } from '@/shared/components/ContextMenu';
import type { ProjectCommands } from '@/shared/types/activeProject';
import { WorkspaceSession } from '@/shared/utils/workspaceRef';
import { flushMicrotasks } from '@/testing/async';

const mocks = vi.hoisted(() => ({
  insertToSessionAgent: vi.fn(),
  copyToClipboard: vi.fn(),
  notify: vi.fn(),
}));

vi.mock('@/features/agent-chat/api/insertToSessionAgent', () => ({
  insertToSessionAgent: mocks.insertToSessionAgent,
}));
vi.mock('@/shared/hooks/useCopyToClipboard', () => ({
  useCopyToClipboard: () => mocks.copyToClipboard,
}));
vi.mock('@/shared/store/notificationStore', () => ({
  notify: mocks.notify,
}));

import { useCommitContextMenu } from '../useCommitContextMenu';

const PARENT_HASH = 'b'.repeat(40);
const HEAD_HASH = 'a'.repeat(40);
const CHILD_HASH = 'c'.repeat(40);

function makeCommit(overrides: Partial<CommitEntry> = {}): CommitEntry {
  return {
    hash: HEAD_HASH,
    short_hash: HEAD_HASH.slice(0, 7),
    author: 'Alice',
    timestamp: '2026-12-15T00:00:00Z',
    message: 'feat: add commit menu',
    refs: '',
    parents: [PARENT_HASH],
    ...overrides,
  };
}

function makeCommands(overrides: Partial<Record<keyof ProjectCommands, unknown>> = {}) {
  return {
    getHeadHash: vi.fn().mockResolvedValue(HEAD_HASH),
    cherryPick: vi.fn().mockResolvedValue(undefined),
    checkoutDetached: vi.fn().mockResolvedValue(undefined),
    revert: vi.fn().mockResolvedValue(undefined),
    undoCommit: vi.fn().mockResolvedValue(undefined),
    createBranch: vi.fn().mockResolvedValue(undefined),
    createTag: vi.fn().mockResolvedValue(undefined),
    resetToCommit: vi.fn().mockResolvedValue(undefined),
    ...overrides,
  } as unknown as ProjectCommands & {
    getHeadHash: ReturnType<typeof vi.fn>;
    cherryPick: ReturnType<typeof vi.fn>;
    checkoutDetached: ReturnType<typeof vi.fn>;
    revert: ReturnType<typeof vi.fn>;
    undoCommit: ReturnType<typeof vi.fn>;
    createBranch: ReturnType<typeof vi.fn>;
    createTag: ReturnType<typeof vi.fn>;
    resetToCommit: ReturnType<typeof vi.fn>;
  };
}

function setup(overrides: Record<string, unknown> = {}) {
  const commands = (overrides.commands as ReturnType<typeof makeCommands>) ?? makeCommands();
  const commit = makeCommit();
  const parentCommit = makeCommit({ hash: PARENT_HASH, message: 'init', parents: [] });
  const childCommit = makeCommit({
    hash: CHILD_HASH,
    short_hash: CHILD_HASH.slice(0, 7),
    message: 'feat: next',
    parents: [HEAD_HASH],
  });
  const props = {
    commands,
    workspace: WorkspaceSession.of('p1', null),
    commits: [childCommit, commit, parentCommit],
    onRefresh: vi.fn().mockResolvedValue(undefined),
    onSelectCommit: vi.fn(),
    ...overrides,
  };
  const view = renderHook(() => useCommitContextMenu(props));
  return { view, props, commands, commit, childCommit, parentCommit };
}

function item(items: ContextMenuItem[], label: string) {
  const found = items.find(
    (entry): entry is Exclude<ContextMenuItem, { separator: true }> =>
      entry.separator !== true && entry.label === label,
  );
  if (!found) throw new Error(`menu item not found: ${label}`);
  return found;
}

function openMenuFor(view: ReturnType<typeof setup>['view'], commit: CommitEntry): void {
  act(() => {
    view.result.current.openMenu(commit, { x: 10, y: 20 });
  });
}

async function click(view: ReturnType<typeof setup>['view'], label: string): Promise<void> {
  const target = item(view.result.current.items, label);
  if (target.disabled) throw new Error(`${label} is disabled`);
  await act(async () => {
    target.action();
  });
}

beforeEach(() => {
  mocks.insertToSessionAgent.mockReset();
  mocks.copyToClipboard.mockReset().mockResolvedValue(true);
  mocks.notify.mockReset();
});

describe('useCommitContextMenu', () => {
  it('starts with no menu and empty items', () => {
    const { view } = setup();
    expect(view.result.current.menu).toBeNull();
    expect(view.result.current.items).toEqual([]);
  });

  it('opens and closes the menu at the requested anchor', () => {
    const { view, commit } = setup();
    openMenuFor(view, commit);
    expect(view.result.current.menu).toEqual({ commit, position: { x: 10, y: 20 } });
    act(() => view.result.current.closeMenu());
    expect(view.result.current.menu).toBeNull();
    expect(view.result.current.items).toEqual([]);
  });

  it('reads HEAD hash and enables Undo Commit on the HEAD commit', async () => {
    const { view, commit } = setup();
    openMenuFor(view, commit);
    await act(async () => {
      await flushMicrotasks();
    });
    expect(item(view.result.current.items, 'Undo Commit...').disabled).toBeFalsy();
  });

  it('copies the full revision hash', async () => {
    const { view, commit } = setup();
    openMenuFor(view, commit);
    await click(view, 'Copy Revision Number');
    expect(mocks.copyToClipboard).toHaveBeenCalledWith(HEAD_HASH, 'commit hash');
  });

  it('cherry-picks, refreshes and re-reads HEAD', async () => {
    const { view, commit, commands, props } = setup();
    openMenuFor(view, commit);
    await click(view, 'Cherry-Pick');

    await act(async () => {
      await flushMicrotasks();
    });
    expect(commands.cherryPick).toHaveBeenCalledWith(HEAD_HASH);
    expect(props.onRefresh).toHaveBeenCalledTimes(1);
    await act(async () => {
      await flushMicrotasks();
    });
    expect(commands.getHeadHash.mock.calls.length).toBeGreaterThanOrEqual(2);
  });

  it('checks out a detached revision and reverts', async () => {
    const { view, commit, commands } = setup();
    openMenuFor(view, commit);
    await click(view, 'Checkout Revision');
    await act(async () => {
      await flushMicrotasks();
    });
    expect(commands.checkoutDetached).toHaveBeenCalledWith(HEAD_HASH);

    await click(view, 'Revert Commit');
    await act(async () => {
      await flushMicrotasks();
    });
    expect(commands.revert).toHaveBeenCalledWith(HEAD_HASH);
  });

  it('undoes the HEAD commit', async () => {
    const { view, commit, commands } = setup();
    openMenuFor(view, commit);
    await act(async () => {
      await flushMicrotasks();
    });
    expect(item(view.result.current.items, 'Undo Commit...').disabled).toBeFalsy();
    await click(view, 'Undo Commit...');
    await act(async () => {
      await flushMicrotasks();
    });
    expect(commands.undoCommit).toHaveBeenCalledTimes(1);
  });

  it('notifies an error and does not refresh when a write fails', async () => {
    const commands = makeCommands({
      cherryPick: vi.fn().mockRejectedValue('cherry-pick conflict'),
    });
    const { view, commit, props } = setup({ commands });
    openMenuFor(view, commit);
    await click(view, 'Cherry-Pick');

    await act(async () => {
      await flushMicrotasks();
    });
    expect(mocks.notify).toHaveBeenCalledWith('cherry-pick conflict', 'error');
    expect(props.onRefresh).not.toHaveBeenCalled();
  });

  it('adds the commit id and message to the agent input without sending', async () => {
    mocks.insertToSessionAgent.mockReturnValue({ ok: true });
    const { view, commit, props } = setup();
    openMenuFor(view, commit);
    await click(view, 'Add to Agent Context');

    expect(mocks.insertToSessionAgent).toHaveBeenCalledWith(
      props.workspace,
      `Commit: ${HEAD_HASH}\nfeat: add commit menu`,
    );
    expect(mocks.notify).toHaveBeenCalledWith(
      `Added commit ${HEAD_HASH.slice(0, 7)} to agent input`,
      'info',
    );
    expect(mocks.copyToClipboard).not.toHaveBeenCalled();
  });

  it('falls back to the clipboard when no agent target is available', async () => {
    mocks.insertToSessionAgent.mockReturnValue({ ok: false });
    const { view, commit } = setup();
    openMenuFor(view, commit);
    await click(view, 'Add to Agent Context');

    await act(async () => {
      await flushMicrotasks();
    });
    expect(mocks.copyToClipboard).toHaveBeenCalledWith(
      `Commit: ${HEAD_HASH}\nfeat: add commit menu`,
      'commit context',
    );
    await act(async () => {
      await flushMicrotasks();
    });
    expect(mocks.notify).toHaveBeenCalledWith('Copied commit context to clipboard', 'info');
  });

  it('navigates to the parent and child commits in the loaded list', async () => {
    const { view, commit, props } = setup();
    openMenuFor(view, commit);
    await click(view, 'Go to Parent Commit');
    expect(props.onSelectCommit).toHaveBeenCalledWith(PARENT_HASH);

    await click(view, 'Go to Child Commit');
    expect(props.onSelectCommit).toHaveBeenCalledWith(CHILD_HASH);
  });

  it('opens the new-branch dialog and submits the branch name with the commit as start point', async () => {
    const { view, commit, commands, props } = setup();
    openMenuFor(view, commit);
    await click(view, 'New Branch...');
    expect(view.result.current.dialog).toEqual({ kind: 'new-branch', commit });

    let ok = false;
    await act(async () => {
      ok = await view.result.current.submitNewBranch('  feature/menu  ');
    });
    expect(ok).toBe(true);
    expect(commands.createBranch).toHaveBeenCalledWith('feature/menu', HEAD_HASH);
    expect(props.onRefresh).toHaveBeenCalledTimes(1);
    expect(view.result.current.dialog).toBeNull();
  });

  it('keeps the new-branch dialog open and notifies when the branch write fails', async () => {
    const commands = makeCommands({
      createBranch: vi.fn().mockRejectedValue('branch already exists'),
    });
    const { view, commit } = setup({ commands });
    openMenuFor(view, commit);
    await click(view, 'New Branch...');

    let ok = true;
    await act(async () => {
      ok = await view.result.current.submitNewBranch('feature/menu');
    });
    expect(ok).toBe(false);
    expect(mocks.notify).toHaveBeenCalledWith('branch already exists', 'error');
    expect(view.result.current.dialog).not.toBeNull();
  });

  it('rejects a blank branch name without calling the command', async () => {
    const { view, commit, commands } = setup();
    openMenuFor(view, commit);
    await click(view, 'New Branch...');
    let ok = true;
    await act(async () => {
      ok = await view.result.current.submitNewBranch('   ');
    });
    expect(ok).toBe(false);
    expect(commands.createBranch).not.toHaveBeenCalled();
    expect(view.result.current.dialog).not.toBeNull();
  });

  it('creates a tag at the selected commit', async () => {
    const { view, commit, commands } = setup();
    openMenuFor(view, commit);
    await click(view, 'New Tag...');
    expect(view.result.current.dialog).toEqual({ kind: 'new-tag', commit });

    let ok = false;
    await act(async () => {
      ok = await view.result.current.submitNewTag(' v1.0.0 ', 'release');
    });
    expect(ok).toBe(true);
    expect(commands.createTag).toHaveBeenCalledWith('v1.0.0', 'release', HEAD_HASH);
    expect(view.result.current.dialog).toBeNull();
  });

  it('resets the current branch with the chosen mode', async () => {
    const { view, commit, commands } = setup();
    openMenuFor(view, commit);
    await click(view, 'Reset Current Branch to Here...');
    expect(view.result.current.dialog).toEqual({ kind: 'reset', commit });

    let ok = false;
    await act(async () => {
      ok = await view.result.current.submitReset('hard');
    });
    expect(ok).toBe(true);
    expect(commands.resetToCommit).toHaveBeenCalledWith(HEAD_HASH, 'hard');
    expect(view.result.current.dialog).toBeNull();
  });
});
