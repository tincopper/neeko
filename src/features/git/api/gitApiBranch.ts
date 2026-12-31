import { invoke } from '@tauri-apps/api/core';

import type { WorkspaceSession } from '@/shared/utils/workspaceRef';

import type { GitBranchRef, ResetMode } from '../types';

// ─── Cherry-pick / Revert / Tag ──────────────────────────────────────────────

export function cherryPick(workspace: WorkspaceSession, commitHash: string): Promise<void> {
  return invoke<void>('cherry_pick', { workspace, commitHash });
}

export function revert(workspace: WorkspaceSession, commitHash: string): Promise<void> {
  return invoke<void>('revert', { workspace, commitHash });
}

export function createTag(
  workspace: WorkspaceSession,
  name: string,
  message: string,
  target?: string | null,
): Promise<void> {
  return invoke<void>('create_tag', {
    workspace,
    name,
    message,
    target: target ?? null,
  });
}

/** Reset the current branch (HEAD) to a commit; `mode` decides index/worktree handling. */
export function resetToCommit(
  workspace: WorkspaceSession,
  commitHash: string,
  mode: ResetMode,
): Promise<void> {
  return invoke<void>('reset_to_commit', { workspace, commitHash, mode });
}

/** Undo the current HEAD commit (`git reset --soft HEAD~1`). */
export function undoCommit(workspace: WorkspaceSession): Promise<void> {
  return invoke<void>('undo_commit', { workspace });
}

/** Current HEAD commit hash (`null` for an unborn branch). */
export function getHeadHash(workspace: WorkspaceSession): Promise<string | null> {
  return invoke<string | null>('get_head_hash', { workspace });
}

// ─── Branching ───────────────────────────────────────────────────────────────

export function checkoutBranch(workspace: WorkspaceSession, branch: GitBranchRef): Promise<void> {
  return invoke<void>('checkout_branch', { workspace, branch });
}

export function createBranch(
  workspace: WorkspaceSession,
  branchName: string,
  startPoint?: string | null,
): Promise<void> {
  return invoke<void>('create_branch', { workspace, branchName, startPoint });
}

export function deleteBranch(
  workspace: WorkspaceSession,
  branchName: string,
  force?: boolean,
): Promise<void> {
  return invoke<void>('delete_branch', { workspace, branchName, force });
}

export function renameBranch(
  workspace: WorkspaceSession,
  oldName: string,
  newName: string,
): Promise<void> {
  return invoke<void>('rename_branch', { workspace, oldName, newName });
}

export function mergeBranch(workspace: WorkspaceSession, branchRef: string): Promise<void> {
  return invoke<void>('merge_branch', { workspace, branchRef });
}

export function rebaseBranch(workspace: WorkspaceSession, branchRef: string): Promise<void> {
  return invoke<void>('rebase_branch', { workspace, branchRef });
}

export function checkoutDetached(workspace: WorkspaceSession, commitHash: string): Promise<void> {
  return invoke<void>('checkout_detached', { workspace, commitHash });
}
