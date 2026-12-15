import type { CommitEntry } from '@/features/git/types';

/**
 * Text inserted into the agent input for "Add to Agent Context".
 *
 * Pure and stable so both the hook and tests agree on the exact payload:
 * full commit hash + full commit message (subject and body).
 */
export function formatCommitForAgent(commit: Pick<CommitEntry, 'hash' | 'message'>): string {
  return `Commit: ${commit.hash}\n${commit.message}`;
}
