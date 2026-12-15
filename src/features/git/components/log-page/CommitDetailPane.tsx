import { memo, useMemo, type ReactNode } from 'react';

import type { CommitDetail, CommitFileChange } from '@/features/git/types';

import type { LogFocusZone } from '../../hooks/log-page/useLogKeyboardNav';

import { CommitDetailHeader } from './CommitDetailHeader';
import { CommitDetailHintBar } from './CommitDetailHintBar';
import { CommitFileList } from './CommitFileList';
import { CommitFilesSummary } from './CommitFilesSummary';
import { summarizeFileChanges } from './fileChangeUtils';

export interface CommitDetailPaneProps {
  selectedHash: string | null;
  detail: CommitDetail | null;
  files: CommitFileChange[];
  loading: boolean;
  error: string | null;
  branches: string[];
  activeFilePath: string | null;
  selectedPaths: ReadonlySet<string>;
  focusZone: LogFocusZone;
  expanded: boolean;
  filesCollapsed: boolean;
  onToggleExpanded: (expanded: boolean) => void;
  onToggleFilesCollapsed: () => void;
  onSelectFile: (path: string, multi: boolean) => void;
  onOpenPaths: (paths: string[]) => void;
  onRetry: () => void;
}

/** Right-hand commit detail pane: header + changed files + hint bar. */
function CommitDetailPaneComponent({
  selectedHash,
  detail,
  files,
  loading,
  error,
  branches,
  activeFilePath,
  selectedPaths,
  focusZone,
  expanded,
  filesCollapsed,
  onToggleExpanded,
  onToggleFilesCollapsed,
  onSelectFile,
  onOpenPaths,
  onRetry,
}: CommitDetailPaneProps) {
  const summary = useMemo(() => summarizeFileChanges(files), [files]);

  let body: ReactNode;
  if (!selectedHash) {
    body = (
      <div
        data-testid="detail-empty"
        className="flex min-h-0 flex-1 items-center justify-center p-4 text-[calc(var(--font-size)-1px)] text-text-muted"
      >
        Select a commit
      </div>
    );
  } else if (loading && !detail) {
    body = (
      <div data-testid="detail-loading" className="flex flex-col gap-2 p-3">
        <div className="h-4 w-3/4 animate-pulse rounded bg-bg-tertiary" />
        <div className="h-3 w-1/2 animate-pulse rounded bg-bg-tertiary" />
        <div className="h-3 w-2/3 animate-pulse rounded bg-bg-tertiary" />
      </div>
    );
  } else if (error && !detail) {
    body = (
      <div
        data-testid="detail-error"
        className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 p-4 text-center"
      >
        <span className="text-[calc(var(--font-size)-1px)] text-accent-red">
          Failed to load commit details
        </span>
        <button
          type="button"
          data-testid="detail-retry"
          className="rounded-md border border-border px-2 py-0.5 text-[calc(var(--font-size)-1px)] text-text-secondary hover:bg-bg-hover hover:text-text-primary cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-blue"
          onClick={onRetry}
        >
          Retry
        </button>
      </div>
    );
  } else if (detail) {
    body = (
      <>
        <div className="max-h-[55%] shrink-0 overflow-auto">
          <CommitDetailHeader
            detail={detail}
            branches={branches}
            expanded={expanded}
            onToggleExpanded={onToggleExpanded}
          />
        </div>
        <CommitFilesSummary
          summary={summary}
          collapsed={filesCollapsed}
          onToggleCollapsed={onToggleFilesCollapsed}
        />
        {filesCollapsed ? (
          <div className="min-h-0 flex-1" />
        ) : (
          <CommitFileList
            files={files}
            activeFilePath={activeFilePath}
            selectedPaths={selectedPaths}
            focusZone={focusZone}
            onSelectFile={onSelectFile}
            onOpenPaths={onOpenPaths}
          />
        )}
      </>
    );
  } else {
    body = <div className="min-h-0 flex-1" />;
  }

  return (
    <div data-testid="commit-detail-pane" className="flex h-full min-h-0 flex-col">
      {body}
      <CommitDetailHintBar />
    </div>
  );
}

export const CommitDetailPane = memo(CommitDetailPaneComponent);
