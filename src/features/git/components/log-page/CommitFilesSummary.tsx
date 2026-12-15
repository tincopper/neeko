import { ChevronDown, ChevronRight } from '@/shared/components/icons';

import type { FileChangeSummary } from './fileChangeUtils';

export interface CommitFilesSummaryProps {
  summary: FileChangeSummary;
  collapsed: boolean;
  onToggleCollapsed: () => void;
}

/** Changed files summary header: `更改了 N 个文件 +A -D` + collapse toggle. */
export function CommitFilesSummary({
  summary,
  collapsed,
  onToggleCollapsed,
}: CommitFilesSummaryProps) {
  return (
    <div
      data-testid="detail-files-summary"
      className="flex shrink-0 items-center gap-1.5 border-b border-border/40 px-3 py-1.5"
    >
      <span className="text-[calc(var(--font-size)-1px)] font-medium text-text-primary">
        Changed {summary.count} {summary.count === 1 ? 'file' : 'files'}
      </span>
      <span className="text-[calc(var(--font-size)-1px)] tabular-nums text-accent-green">
        +{summary.additions}
      </span>
      <span className="text-[calc(var(--font-size)-1px)] tabular-nums text-accent-red">
        -{summary.deletions}
      </span>
      <button
        type="button"
        data-testid="detail-files-toggle"
        title={collapsed ? 'Show file changes' : 'Hide file changes'}
        aria-label={collapsed ? 'Show file changes' : 'Hide file changes'}
        aria-expanded={!collapsed}
        className="ml-auto inline-flex size-5 shrink-0 items-center justify-center rounded text-text-muted hover:bg-bg-hover hover:text-text-primary cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-blue"
        onClick={onToggleCollapsed}
      >
        {collapsed ? <ChevronRight size={12} /> : <ChevronDown size={12} />}
      </button>
    </div>
  );
}
