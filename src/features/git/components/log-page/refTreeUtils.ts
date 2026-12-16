/** Pure tree building / filtering for the Git log panel ref sidebar. */

import type { GitBranchRef, GitRefEntry } from '@/features/git/types';

export interface RefTreeFolderNode {
  kind: 'folder';
  /** Segment label shown on the folder row (e.g. `feature`). */
  name: string;
  /** Full slash-joined path (`feature/x`). */
  path: string;
  children: RefTreeNode[];
}

export interface RefTreeBranchNode {
  kind: 'branch';
  /** Leaf segment label (e.g. `x` or `main`). */
  name: string;
  /** Full branch name (`feature/x` / `main`). */
  fullName: string;
  entry: GitRefEntry;
}

export type RefTreeNode = RefTreeFolderNode | RefTreeBranchNode;

function compareNodes(a: RefTreeNode, b: RefTreeNode): number {
  if (a.kind !== b.kind) return a.kind === 'folder' ? -1 : 1;
  return a.name.localeCompare(b.name);
}

function sortNodes(nodes: RefTreeNode[]): RefTreeNode[] {
  nodes.sort(compareNodes);
  for (const node of nodes) {
    if (node.kind === 'folder') node.children.sort(compareNodes);
  }
  return nodes;
}

function insertBranch(roots: RefTreeNode[], entry: GitRefEntry): void {
  const segments = entry.name.split('/').filter(Boolean);
  if (segments.length === 0) return;
  let level = roots;
  for (let i = 0; i < segments.length - 1; i++) {
    const path = segments.slice(0, i + 1).join('/');
    const segment = segments[i];
    let folder = level.find((n): n is RefTreeFolderNode => n.kind === 'folder' && n.path === path);
    if (!folder) {
      folder = { kind: 'folder', name: segment, path, children: [] };
      level.push(folder);
    }
    level = folder.children;
  }
  level.push({
    kind: 'branch',
    name: segments[segments.length - 1],
    fullName: entry.name,
    entry,
  });
}

/**
 * Build a hierarchy from local branches by splitting on `/`.
 * Folders sort before leaves at each level, alphabetically.
 */
export function buildRefTreeHierarchy(entries: GitRefEntry[]): RefTreeNode[] {
  const roots: RefTreeNode[] = [];
  for (const entry of entries) insertBranch(roots, entry);
  return sortNodes(roots);
}

/** Filter flat ref entries (remotes / tags) by case-insensitive substring match. */
export function filterRefEntries(entries: GitRefEntry[], query: string): GitRefEntry[] {
  const q = query.trim().toLowerCase();
  if (!q) return entries;
  return entries.filter((e) => e.name.toLowerCase().includes(q));
}

function branchMatches(branch: RefTreeBranchNode, q: string): boolean {
  return branch.fullName.toLowerCase().includes(q) || branch.name.toLowerCase().includes(q);
}

/**
 * Filter the local branch tree by case-insensitive substring match.
 * Matching folders keep their subtree; folders containing matching leaves stay as
 * ancestors with only the matched children.
 */
export function filterRefTree(nodes: RefTreeNode[], query: string): RefTreeNode[] {
  const q = query.trim().toLowerCase();
  if (!q) return nodes;
  const out: RefTreeNode[] = [];
  for (const node of nodes) {
    if (node.kind === 'branch') {
      if (branchMatches(node, q)) out.push(node);
      continue;
    }
    if (node.path.toLowerCase().includes(q) || node.name.toLowerCase().includes(q)) {
      out.push(node);
      continue;
    }
    const children = filterRefTree(node.children, q);
    if (children.length > 0) out.push({ ...node, children });
  }
  return out;
}

/**
 * Convert a ref-tree entry to the structured branch ref consumed by the
 * branch context menu. Local names map directly; remote names split at the
 * first `/` (`origin/feature/login` → remote `origin`, name `feature/login`).
 * Tags have no branch-menu equivalent and slash-less remotes cannot be split,
 * so both return `null` (no menu).
 */
export function branchRefFromRefEntry(entry: GitRefEntry): GitBranchRef | null {
  switch (entry.kind) {
    case 'local':
      return { kind: 'local', name: entry.name };
    case 'remote': {
      const slash = entry.name.indexOf('/');
      if (slash <= 0 || slash === entry.name.length - 1) return null;
      return {
        kind: 'remote',
        remote: entry.name.slice(0, slash),
        name: entry.name.slice(slash + 1),
      };
    }
    default:
      return null;
  }
}

/** Count branches (leaves) in the local tree, ignoring folder nodes. */
export function countTreeBranches(nodes: RefTreeNode[]): number {
  let count = 0;
  for (const node of nodes) {
    if (node.kind === 'branch') count += 1;
    else count += countTreeBranches(node.children);
  }
  return count;
}
