import type { CommitEntry } from '@/features/git/types';

/** Anchor for the commit context menu (right-clicked commit + pointer position). */
export interface CommitMenuAnchor {
  commit: CommitEntry;
  position: { x: number; y: number };
}

/** Input dialogs opened from the commit context menu. */
export type CommitActionDialogState =
  | { kind: 'new-branch'; commit: CommitEntry }
  | { kind: 'new-tag'; commit: CommitEntry }
  | { kind: 'reset'; commit: CommitEntry };
