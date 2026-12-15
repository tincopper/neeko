import { useEffect, type RefObject } from 'react';

import type { CommitEntry, CommitFileChange } from '@/shared/types';

export type LogFocusZone = 'commits' | 'files';

export interface UseLogKeyboardNavOptions {
  enabled: boolean;
  focusZone: LogFocusZone;
  commits: CommitEntry[];
  selectedHash: string | null;
  files: CommitFileChange[];
  searchInputRef: RefObject<HTMLInputElement>;
  panelRef: RefObject<HTMLElement>;
  onSelectCommit: (hash: string) => void;
  onFocusZoneChange: (zone: LogFocusZone) => void;
  onMoveActiveFile: (delta: number) => void;
  onOpenActiveFile: () => void;
}

function isEditableTarget(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el) return false;
  const tag = el.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || Boolean(el.isContentEditable);
}

/**
 * Keyboard navigation for the Git log panel (only mounted while the panel is visible).
 *
 * - ⌘F / Ctrl+F focuses the message/hash search box (skipped inside editable controls);
 * - Tab switches focus between the commit list and the file list;
 * - ↑/↓ (and J/K) move the selected commit or the active file;
 * - Enter moves focus from commits to files; in the file zone it opens the active diff.
 *
 * List navigation only hijacks keys when the event originates inside the panel so the
 * editor / other workspace shortcuts keep working while the panel is open.
 */
export function useLogKeyboardNav({
  enabled,
  focusZone,
  commits,
  selectedHash,
  files,
  searchInputRef,
  panelRef,
  onSelectCommit,
  onFocusZoneChange,
  onMoveActiveFile,
  onOpenActiveFile,
}: UseLogKeyboardNavOptions): void {
  useEffect(() => {
    if (!enabled) return;

    const handler = (e: KeyboardEvent) => {
      if (isEditableTarget(e.target)) return;

      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'f') {
        e.preventDefault();
        searchInputRef.current?.focus();
        return;
      }

      const target = e.target as Node | null;
      const inPanel = Boolean(panelRef.current && target && panelRef.current.contains(target));
      if (!inPanel) return;

      if (e.key === 'Tab') {
        e.preventDefault();
        const next = focusZone === 'commits' ? (files.length > 0 ? 'files' : 'commits') : 'commits';
        if (next !== focusZone) onFocusZoneChange(next);
        return;
      }

      const isDown = e.key === 'ArrowDown' || e.key === 'j' || e.key === 'J';
      const isUp = e.key === 'ArrowUp' || e.key === 'k' || e.key === 'K';
      if (isDown || isUp) {
        if (e.metaKey || e.ctrlKey || e.altKey) return;
        const dir = isDown ? 1 : -1;
        if (focusZone === 'commits') {
          if (commits.length === 0) return;
          e.preventDefault();
          const idx = selectedHash ? commits.findIndex((c) => c.hash === selectedHash) : -1;
          const nextIdx =
            idx < 0
              ? dir > 0
                ? 0
                : commits.length - 1
              : Math.min(commits.length - 1, Math.max(0, idx + dir));
          const next = commits[nextIdx];
          if (next && next.hash !== selectedHash) onSelectCommit(next.hash);
        } else {
          if (files.length === 0) return;
          e.preventDefault();
          onMoveActiveFile(dir);
        }
        return;
      }

      if (e.key === 'Enter') {
        if (focusZone === 'files') {
          e.preventDefault();
          onOpenActiveFile();
        } else if (files.length > 0) {
          e.preventDefault();
          onFocusZoneChange('files');
        }
      }
    };

    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [
    enabled,
    focusZone,
    commits,
    selectedHash,
    files.length,
    searchInputRef,
    panelRef,
    onSelectCommit,
    onFocusZoneChange,
    onMoveActiveFile,
    onOpenActiveFile,
  ]);
}
