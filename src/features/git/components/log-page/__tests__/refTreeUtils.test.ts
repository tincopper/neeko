// @vitest-environment node
import { describe, expect, it } from 'vitest';

import type { GitRefEntry } from '@/features/git/types';

import {
  branchRefFromRefEntry,
  buildRefTreeHierarchy,
  countTreeBranches,
  filterRefEntries,
  filterRefTree,
  type RefTreeNode,
} from '../refTreeUtils';

function ref(name: string, kind: GitRefEntry['kind'] = 'local'): GitRefEntry {
  return { name, kind, target_hash: 'abc' };
}

function flatten(nodes: RefTreeNode[]): string[] {
  const out: string[] = [];
  for (const node of nodes) {
    if (node.kind === 'branch') out.push(node.fullName);
    else out.push(`${node.path}/`, ...flatten(node.children));
  }
  return out;
}

describe('buildRefTreeHierarchy', () => {
  it('groups slash-separated branches into folders and sorts folders first', () => {
    const tree = buildRefTreeHierarchy([
      ref('main'),
      ref('feature/x'),
      ref('feature/a/b'),
      ref('backup/old'),
      ref('multi-agent'),
    ]);
    expect(flatten(tree)).toEqual([
      'backup/',
      'backup/old',
      'feature/',
      'feature/a/',
      'feature/a/b',
      'feature/x',
      'main',
      'multi-agent',
    ]);
    expect(countTreeBranches(tree)).toBe(5);
  });

  it('keeps leaf labels as the final segment', () => {
    const tree = buildRefTreeHierarchy([ref('feature/x')]);
    const folder = tree[0];
    expect(folder.kind).toBe('folder');
    if (folder.kind !== 'folder') return;
    expect(folder.name).toBe('feature');
    expect(folder.children[0].kind).toBe('branch');
    if (folder.children[0].kind !== 'branch') return;
    expect(folder.children[0].name).toBe('x');
    expect(folder.children[0].fullName).toBe('feature/x');
  });
});

describe('filterRefTree', () => {
  it('returns the same tree for blank queries', () => {
    const tree = buildRefTreeHierarchy([ref('main'), ref('feature/x')]);
    expect(filterRefTree(tree, '  ')).toBe(tree);
  });

  it('keeps ancestor folders for matching leaves (case-insensitive)', () => {
    const tree = buildRefTreeHierarchy([
      ref('main'),
      ref('feature/x'),
      ref('feature/y'),
      ref('fix/bug'),
    ]);
    const filtered = filterRefTree(tree, 'BUG');
    expect(flatten(filtered)).toEqual(['fix/', 'fix/bug']);
  });

  it('keeps the whole subtree when the folder itself matches', () => {
    const tree = buildRefTreeHierarchy([ref('feature/x'), ref('feature/y'), ref('main')]);
    const filtered = filterRefTree(tree, 'feature');
    expect(flatten(filtered)).toEqual(['feature/', 'feature/x', 'feature/y']);
  });
});

describe('branchRefFromRefEntry', () => {
  it('maps a local entry directly, preserving slashes in the name', () => {
    expect(branchRefFromRefEntry(ref('feature/login', 'local'))).toEqual({
      kind: 'local',
      name: 'feature/login',
    });
  });

  it('splits a remote entry at the first slash', () => {
    expect(branchRefFromRefEntry(ref('origin/feature/login', 'remote'))).toEqual({
      kind: 'remote',
      remote: 'origin',
      name: 'feature/login',
    });
    expect(branchRefFromRefEntry(ref('upstream/main', 'remote'))).toEqual({
      kind: 'remote',
      remote: 'upstream',
      name: 'main',
    });
  });

  it('returns null for tags and for remotes without a slash', () => {
    expect(branchRefFromRefEntry(ref('v1.0.0', 'tag'))).toBeNull();
    expect(branchRefFromRefEntry(ref('origin', 'remote'))).toBeNull();
    // Leading/trailing slash would yield an empty remote or branch name.
    expect(branchRefFromRefEntry(ref('/main', 'remote'))).toBeNull();
    expect(branchRefFromRefEntry(ref('origin/', 'remote'))).toBeNull();
  });
});

describe('filterRefEntries', () => {
  it('filters remotes/tags by substring, case-insensitive', () => {
    const entries = [ref('origin/main', 'remote'), ref('origin/dev', 'remote')];
    expect(filterRefEntries(entries, 'DEV').map((e) => e.name)).toEqual(['origin/dev']);
    expect(filterRefEntries(entries, '')).toBe(entries);
  });
});
