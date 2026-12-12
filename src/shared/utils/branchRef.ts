import type { GitBranchRef } from '@/shared/types';

export function branchRefLabel(branch: GitBranchRef): string {
  return branch.kind === 'local' ? branch.name : `${branch.remote}/${branch.name}`;
}

export function branchRefKey(branch: GitBranchRef): string {
  return branch.kind === 'local'
    ? `local:${branch.name}`
    : `remote:${branch.remote}:${branch.name}`;
}

export function isCurrentBranch(branch: GitBranchRef, currentBranch: string): boolean {
  return branch.kind === 'local' && branch.name === currentBranch;
}
