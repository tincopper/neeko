import type { CommitEntry } from '@/features/git/types';
import type { ContextMenuItem } from '@/shared/components/ContextMenu';
import {
  ArrowLeft,
  ArrowRight,
  Combine,
  Copy,
  ExternalLink,
  FileOutput,
  FolderOpen,
  GitBranchPlus,
  GitCompare,
  GitFork,
  ListTree,
  Merge,
  MessageSquarePlus,
  Pencil,
  RotateCcw,
  SquareArrowOutUpRight,
  Tag,
  Trash2,
  Undo,
  Undo2,
  Upload,
  type LucideIcon,
} from '@/shared/components/icons';

/** Callbacks for the P0 commit actions (pure data; the builder never touches stores/IPC). */
export interface CommitContextMenuActions {
  onCopyRevision: (commit: CommitEntry) => void;
  onAddToAgentContext: (commit: CommitEntry) => void;
  onCherryPick: (commit: CommitEntry) => void;
  onCheckoutRevision: (commit: CommitEntry) => void;
  onReset: (commit: CommitEntry) => void;
  onRevert: (commit: CommitEntry) => void;
  onUndoCommit: () => void;
  onNewBranch: (commit: CommitEntry) => void;
  onNewTag: (commit: CommitEntry) => void;
  onGoToChild: (commit: CommitEntry) => void;
  onGoToParent: (commit: CommitEntry) => void;
}

export interface CommitContextMenuContext {
  commit: CommitEntry;
  /** Current HEAD commit hash; `null` when unknown (unborn branch / failed read). */
  headHash: string | null;
  /** Loaded commit list (reachability check for parent/child navigation). */
  commits: CommitEntry[];
  actions: CommitContextMenuActions;
}

/**
 * First (newest) loaded commit that lists `commit` as a parent, or `null`.
 * The list is ordered newest → oldest, so the first match is the child commit.
 */
export function findChildCommit(commit: CommitEntry, commits: CommitEntry[]): CommitEntry | null {
  return commits.find((candidate) => candidate.parents.includes(commit.hash)) ?? null;
}

function enabled(label: string, icon: LucideIcon, run: () => void): ContextMenuItem {
  return { label, icon, action: run };
}

function disabled(label: string, icon: LucideIcon): ContextMenuItem {
  return { label, icon, disabled: true };
}

/**
 * Declarative commit context menu (same items for the bottom Git log panel and
 * the Git Control History tab). Order and grouping mirror the reference menu;
 * P0 entries are enabled per their predicates, everything else stays disabled
 * (and therefore actionless — `ContextMenuItem` forbids an action on disabled items).
 */
export function buildCommitContextMenuItems(ctx: CommitContextMenuContext): ContextMenuItem[] {
  const { commit, headHash, commits, actions } = ctx;
  const isHead = headHash !== null && commit.hash === headHash;
  const isRoot = commit.parents.length === 0;
  const isMerge = commit.parents.length > 1;
  const firstParent = commit.parents[0];
  const parentReachable = !isRoot && commits.some((candidate) => candidate.hash === firstParent);
  const child = findChildCommit(commit, commits);

  return [
    enabled('Copy Revision Number', Copy, () => actions.onCopyRevision(commit)),
    enabled('Add to Agent Context', MessageSquarePlus, () => actions.onAddToAgentContext(commit)),
    disabled('Create Patch...', FileOutput),
    enabled('Cherry-Pick', GitFork, () => actions.onCherryPick(commit)),
    { separator: true },
    enabled('Checkout Revision', SquareArrowOutUpRight, () => actions.onCheckoutRevision(commit)),
    disabled('Show Repository at Revision', FolderOpen),
    disabled('Compare with Local', GitCompare),
    { separator: true },
    enabled('Reset Current Branch to Here...', RotateCcw, () => actions.onReset(commit)),
    isMerge
      ? disabled('Revert Commit', Undo2)
      : enabled('Revert Commit', Undo2, () => actions.onRevert(commit)),
    isHead && !isRoot
      ? enabled('Undo Commit...', Undo, () => actions.onUndoCommit())
      : disabled('Undo Commit...', Undo),
    { separator: true },
    disabled('Edit Commit Message...', Pencil),
    disabled('Fixup...', Combine),
    disabled('Squash Into...', Merge),
    disabled('Drop Commit', Trash2),
    disabled('Interactively Rebase from Here...', ListTree),
    disabled('Push All up to Here...', Upload),
    { separator: true },
    enabled('New Branch...', GitBranchPlus, () => actions.onNewBranch(commit)),
    enabled('New Tag...', Tag, () => actions.onNewTag(commit)),
    { separator: true },
    child
      ? enabled('Go to Child Commit', ArrowLeft, () => actions.onGoToChild(commit))
      : disabled('Go to Child Commit', ArrowLeft),
    parentReachable
      ? enabled('Go to Parent Commit', ArrowRight, () => actions.onGoToParent(commit))
      : disabled('Go to Parent Commit', ArrowRight),
    { separator: true },
    disabled('View in browser', ExternalLink),
  ];
}
