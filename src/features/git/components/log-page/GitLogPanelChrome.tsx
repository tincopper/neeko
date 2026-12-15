import type { MouseEvent } from 'react';

import { cn } from '@/lib/utils';
import { GitBranch, X } from '@/shared/components/icons';

/** Top-edge drag handle for the bottom Git log Island panel. */
export function GitLogPanelDragHandle({
  active = false,
  onMouseDown,
}: {
  active?: boolean;
  onMouseDown: (e: MouseEvent) => void;
}) {
  return (
    <>
      {/* Top-edge drag handle */}
      {/* eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions */}
      <div
        className="absolute top-0 left-0 right-0 h-3 z-20 cursor-row-resize select-none group"
        onMouseDown={onMouseDown}
        title="Drag to resize git log panel"
        role="separator"
        aria-orientation="horizontal"
        aria-label="Resize git log panel"
      >
        <div
          className={cn(
            'absolute left-0 right-0 top-0 h-1 transition-colors rounded-t-lg',
            active ? 'bg-accent-blue/60' : 'bg-transparent group-hover:bg-accent-blue/50',
          )}
        />
        <div
          className={cn(
            'absolute left-1/2 top-1 -translate-x-1/2 w-8 h-[3px] rounded-full transition-colors',
            active ? 'bg-accent-blue' : 'bg-border/80 group-hover:bg-accent-blue/70',
          )}
        />
      </div>
    </>
  );
}

/** Panel header row: icon + title + close button. */
export function GitLogPanelHeader({ onClose }: { onClose: () => void }) {
  return (
    <div className="flex h-8 shrink-0 items-center gap-1 border-b border-border pr-1">
      <div className="inline-flex shrink-0 items-center gap-1.5 px-2.5">
        <GitBranch size={13} className="shrink-0 text-text-secondary" />
        <span className="text-[var(--font-size)] font-medium text-text-primary">Git Log</span>
      </div>
      <div className="flex-1" />
      <button
        type="button"
        data-testid="git-log-panel-close"
        title="Hide git log"
        aria-label="Hide git log"
        className="inline-flex size-6 shrink-0 items-center justify-center rounded text-text-muted hover:bg-bg-hover hover:text-text-primary cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-blue"
        onClick={onClose}
      >
        <X size={14} />
      </button>
    </div>
  );
}
