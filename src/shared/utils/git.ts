import type { GitBranchRef, Worktree } from '@/shared/types';

export function filterWorktreeBranches(
  branches: GitBranchRef[],
  worktrees: Worktree[],
): GitBranchRef[] {
  const excluded = new Set(worktrees.map((wt) => wt.branch));
  return branches.filter((branch) => branch.kind === 'remote' || !excluded.has(branch.name));
}

export function withoutRemoteBranchesWithLocalCounterpart(
  branches: GitBranchRef[],
): GitBranchRef[] {
  const localNames = new Set(
    branches.filter((branch) => branch.kind === 'local').map((branch) => branch.name),
  );
  return branches.filter((branch) => branch.kind === 'local' || !localNames.has(branch.name));
}

export function localBranchNames(branches: GitBranchRef[]): string[] {
  return branches.filter((branch) => branch.kind === 'local').map((branch) => branch.name);
}

/**
 * 判断是否处于 linked worktree 单元：null / undefined / 空字符串 = 主仓单元。
 * 与 `WorkspaceSession.of` 的空串语义一致（避免 '' 被误判为 worktree）。
 */
export function isActiveWorktree(path: string | null | undefined): boolean {
  return path !== null && path !== undefined && path !== '';
}
