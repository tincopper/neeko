// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';

import type { CommitEntry } from '@/features/git/types';
import type { ContextMenuItem } from '@/shared/components/ContextMenu';

import {
  buildCommitContextMenuItems,
  findChildCommit,
  type CommitContextMenuContext,
} from '../commitContextMenuItems';

function entries(items: ContextMenuItem[]) {
  return items.filter((item): item is Exclude<ContextMenuItem, { separator: true }> => {
    return item.separator !== true;
  });
}

function entry(items: ContextMenuItem[], label: string) {
  const found = entries(items).find((item) => item.label === label);
  if (!found) throw new Error(`menu item not found: ${label}`);
  return found;
}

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

const parentCommit = makeCommit({ hash: PARENT_HASH, message: 'init', parents: [] });
const childCommit = makeCommit({
  hash: CHILD_HASH,
  message: 'feat: next',
  parents: [HEAD_HASH],
});

const ALL_LABELS = [
  'Copy Revision Number',
  'Add to Agent Context',
  'Create Patch...',
  'Cherry-Pick',
  '---',
  'Checkout Revision',
  'Show Repository at Revision',
  'Compare with Local',
  '---',
  'Reset Current Branch to Here...',
  'Revert Commit',
  'Undo Commit...',
  '---',
  'Edit Commit Message...',
  'Fixup...',
  'Squash Into...',
  'Drop Commit',
  'Interactively Rebase from Here...',
  'Push All up to Here...',
  '---',
  'New Branch...',
  'New Tag...',
  '---',
  'Go to Child Commit',
  'Go to Parent Commit',
  '---',
  'View in browser',
];

const DISABLED_LABELS = [
  'Create Patch...',
  'Show Repository at Revision',
  'Compare with Local',
  'Edit Commit Message...',
  'Fixup...',
  'Squash Into...',
  'Drop Commit',
  'Interactively Rebase from Here...',
  'Push All up to Here...',
  'View in browser',
];

const P0_LABELS = [
  'Copy Revision Number',
  'Add to Agent Context',
  'Cherry-Pick',
  'Checkout Revision',
  'Reset Current Branch to Here...',
  'Revert Commit',
  'Undo Commit...',
  'New Branch...',
  'New Tag...',
  'Go to Child Commit',
  'Go to Parent Commit',
];

function actions() {
  return {
    onCopyRevision: vi.fn(),
    onAddToAgentContext: vi.fn(),
    onCherryPick: vi.fn(),
    onCheckoutRevision: vi.fn(),
    onReset: vi.fn(),
    onRevert: vi.fn(),
    onUndoCommit: vi.fn(),
    onNewBranch: vi.fn(),
    onNewTag: vi.fn(),
    onGoToChild: vi.fn(),
    onGoToParent: vi.fn(),
  };
}

function context(overrides: Partial<CommitContextMenuContext> = {}): CommitContextMenuContext {
  return {
    commit: makeCommit(),
    headHash: HEAD_HASH,
    commits: [childCommit, makeCommit(), parentCommit],
    actions: actions(),
    ...overrides,
  };
}

describe('buildCommitContextMenuItems', () => {
  it('keeps the reference order and grouping', () => {
    const items = buildCommitContextMenuItems(context());
    expect(items.map((item) => (item.separator === true ? '---' : item.label))).toEqual(ALL_LABELS);
  });

  it('enables all P0 entries on a reachable non-merge HEAD commit', () => {
    const items = buildCommitContextMenuItems(context());
    for (const label of P0_LABELS) {
      const item = entry(items, label);
      expect(item.disabled).toBeFalsy();
      expect('action' in item).toBe(true);
    }
  });

  it('keeps unimplemented entries disabled and actionless', () => {
    const items = buildCommitContextMenuItems(context());
    for (const label of DISABLED_LABELS) {
      const item = entry(items, label);
      expect(item.disabled).toBe(true);
      expect('action' in item).toBe(false);
    }
  });

  it('wires each P0 entry to its callback with the right-clicked commit', () => {
    const ctx = context();
    const commit = ctx.commit;
    const items = buildCommitContextMenuItems(ctx);

    const calls: [string, keyof typeof ctx.actions][] = [
      ['Copy Revision Number', 'onCopyRevision'],
      ['Add to Agent Context', 'onAddToAgentContext'],
      ['Cherry-Pick', 'onCherryPick'],
      ['Checkout Revision', 'onCheckoutRevision'],
      ['Reset Current Branch to Here...', 'onReset'],
      ['Revert Commit', 'onRevert'],
      ['Undo Commit...', 'onUndoCommit'],
      ['New Branch...', 'onNewBranch'],
      ['New Tag...', 'onNewTag'],
      ['Go to Child Commit', 'onGoToChild'],
      ['Go to Parent Commit', 'onGoToParent'],
    ];
    for (const [label, action] of calls) {
      const item = entry(items, label);
      expect(item.disabled).toBeFalsy();
      if (item.disabled) throw new Error(`${label} should be enabled`);
      item.action();
      if (action === 'onUndoCommit') {
        expect(ctx.actions[action]).toHaveBeenCalled();
      } else {
        expect(ctx.actions[action]).toHaveBeenCalledWith(commit);
      }
    }
  });

  it('disables Revert Commit on merge commits', () => {
    const items = buildCommitContextMenuItems(
      context({ commit: makeCommit({ parents: [PARENT_HASH, CHILD_HASH] }) }),
    );
    const revert = entry(items, 'Revert Commit');
    expect(revert.disabled).toBe(true);
    expect('action' in revert).toBe(false);
  });

  it('disables Undo Commit unless the commit is HEAD', () => {
    const items = buildCommitContextMenuItems(
      context({ headHash: HEAD_HASH, commit: parentCommit }),
    );
    const undo = entry(items, 'Undo Commit...');
    expect(undo.disabled).toBe(true);
    expect('action' in undo).toBe(false);
  });

  it('disables Undo Commit on a root commit even when it is HEAD', () => {
    const root = makeCommit({ hash: HEAD_HASH, parents: [] });
    const items = buildCommitContextMenuItems(
      context({ commit: root, headHash: HEAD_HASH, commits: [root] }),
    );
    expect(entry(items, 'Undo Commit...').disabled).toBe(true);
  });

  it('disables Undo Commit when the HEAD hash is unknown', () => {
    const items = buildCommitContextMenuItems(context({ headHash: null }));
    expect(entry(items, 'Undo Commit...').disabled).toBe(true);
  });

  it('disables Go to Parent when the parent is not in the loaded list', () => {
    const items = buildCommitContextMenuItems(context({ commits: [makeCommit()] }));
    const parent = entry(items, 'Go to Parent Commit');
    expect(parent.disabled).toBe(true);
    expect('action' in parent).toBe(false);
  });

  it('disables Go to Parent on a root commit', () => {
    const items = buildCommitContextMenuItems(
      context({ commit: parentCommit, headHash: HEAD_HASH, commits: [parentCommit] }),
    );
    expect(entry(items, 'Go to Parent Commit').disabled).toBe(true);
  });

  it('disables Go to Child when no loaded commit lists it as a parent', () => {
    const items = buildCommitContextMenuItems(context({ commits: [makeCommit(), parentCommit] }));
    const child = entry(items, 'Go to Child Commit');
    expect(child.disabled).toBe(true);
    expect('action' in child).toBe(false);
  });
});

describe('findChildCommit', () => {
  it('returns the first (newest) loaded child commit', () => {
    const newerChild = makeCommit({ hash: 'd'.repeat(40), parents: [HEAD_HASH] });
    const commits = [newerChild, childCommit, makeCommit()];
    expect(findChildCommit(makeCommit(), commits)).toBe(newerChild);
  });

  it('returns null when no loaded commit lists it as a parent', () => {
    expect(findChildCommit(makeCommit(), [makeCommit(), parentCommit])).toBeNull();
  });
});
