import { memo } from 'react';

import { cn } from '@/lib/utils';
import { GitBranch, PanelLeft } from '@/shared/components/icons';

export interface GitLogActivityRailProps {
  onToggleSidebar: () => void;
}

/** Narrow 40px activity rail: sidebar toggle + the active refs view icon (no dead buttons). */
function GitLogActivityRailComponent({ onToggleSidebar }: GitLogActivityRailProps) {
  return (
    <div
      data-testid="git-log-activity-rail"
      className="flex w-10 shrink-0 flex-col items-center gap-1 border-r border-border/40 py-1.5"
    >
      <button
        type="button"
        title="Toggle ref sidebar"
        aria-label="Toggle ref sidebar"
        data-testid="git-log-sidebar-toggle"
        className="inline-flex size-7 items-center justify-center rounded-md text-text-secondary hover:bg-bg-hover hover:text-text-primary cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-blue"
        onClick={onToggleSidebar}
      >
        <PanelLeft size={14} />
      </button>
      <span
        title="References"
        aria-label="References view"
        data-testid="git-log-refs-view"
        className={cn(
          'inline-flex size-7 items-center justify-center rounded-md',
          'bg-accent-blue/10 text-accent-blue',
        )}
      >
        <GitBranch size={14} />
      </span>
    </div>
  );
}

export const GitLogActivityRail = memo(GitLogActivityRailComponent);
