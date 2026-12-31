import { invoke } from '@tauri-apps/api/core';

import type { WorkspaceSession } from '@/shared/utils/workspaceRef';

import type { PRCommit, PRFileChange, PRInfo, PRListItem, PRMergeResult, PrLabel } from '../types';
import type { PRComment, PRReviewComment } from '../types/comment';

// ─── PR Commands ─────────────────────────────────────────────────────────────

export function isGhInstalled(): Promise<boolean> {
  return invoke<boolean>('is_gh_installed_command');
}

export function isGhAuthenticated(): Promise<boolean> {
  return invoke<boolean>('is_gh_authenticated_command');
}

/**
 * Whether the GitLab CLI (`glab`) is installed on this machine.
 *
 * Machine-level fact, not repo-level: the Integrations page asks this without a project.
 */
export function isGlabInstalled(): Promise<boolean> {
  return invoke<boolean>('is_glab_installed_command');
}

/** Whether the user is authenticated with `glab` (machine-level). */
export function isGlabAuthenticated(): Promise<boolean> {
  return invoke<boolean>('is_glab_authenticated_command');
}

export function listPrs(
  workspace: WorkspaceSession,
  state: string,
  limit: number,
): Promise<PRListItem[]> {
  return invoke<PRListItem[]>('list_prs_command', { workspace, state, limit });
}

export function listRepoLabels(workspace: WorkspaceSession): Promise<PrLabel[]> {
  return invoke<PrLabel[]>('list_repo_labels_command', { workspace });
}

export function listRepoAuthors(workspace: WorkspaceSession): Promise<string[]> {
  return invoke<string[]>('list_repo_authors_command', { workspace });
}

export function viewPr(workspace: WorkspaceSession, prNumber: number): Promise<PRInfo> {
  return invoke<PRInfo>('view_pr_command', { workspace, prNumber });
}

export function mergePr(
  workspace: WorkspaceSession,
  prNumber: number,
  method: string,
): Promise<PRMergeResult> {
  return invoke<PRMergeResult>('merge_pr_command', {
    workspace,
    prNumber,
    method,
  });
}

export function closePr(workspace: WorkspaceSession, prNumber: number): Promise<void> {
  return invoke<void>('close_pr_command', { workspace, prNumber });
}

export function listPrFiles(
  workspace: WorkspaceSession,
  prNumber: number,
): Promise<PRFileChange[]> {
  return invoke<PRFileChange[]>('list_pr_files_command', {
    workspace,
    prNumber,
  });
}

export function listPrCommits(workspace: WorkspaceSession, prNumber: number): Promise<PRCommit[]> {
  return invoke<PRCommit[]>('list_pr_commits_command', { workspace, prNumber });
}

// ─── PR Comments ─────────────────────────────────────────────────────────────

export function listPrComments(
  workspace: WorkspaceSession,
  prNumber: number,
): Promise<PRComment[]> {
  return invoke<PRComment[]>('list_pr_comments_command', { workspace, prNumber });
}

export function addPrComment(
  workspace: WorkspaceSession,
  prNumber: number,
  body: string,
): Promise<PRComment> {
  return invoke<PRComment>('add_pr_comment_command', { workspace, prNumber, body });
}

export function editPrComment(
  workspace: WorkspaceSession,
  prNumber: number,
  commentId: string,
  body: string,
): Promise<PRComment> {
  return invoke<PRComment>('edit_pr_comment_command', { workspace, prNumber, commentId, body });
}

export function deletePrComment(
  workspace: WorkspaceSession,
  prNumber: number,
  commentId: string,
): Promise<void> {
  return invoke<void>('delete_pr_comment_command', { workspace, prNumber, commentId });
}

export function addCommentReaction(
  workspace: WorkspaceSession,
  prNumber: number,
  commentId: string,
  emoji: string,
): Promise<void> {
  return invoke<void>('add_comment_reaction_command', { workspace, prNumber, commentId, emoji });
}

export function addPrReviewComment(
  workspace: WorkspaceSession,
  prNumber: number,
  body: string,
  filePath: string,
  line: number,
  side: 'LEFT' | 'RIGHT',
): Promise<PRReviewComment> {
  return invoke<PRReviewComment>('add_pr_review_comment_command', {
    workspace,
    prNumber,
    body,
    filePath,
    line,
    side,
  });
}

export function listPrReviewComments(
  workspace: WorkspaceSession,
  prNumber: number,
): Promise<PRReviewComment[]> {
  return invoke<PRReviewComment[]>('list_pr_review_comments_command', {
    workspace,
    prNumber,
  });
}
