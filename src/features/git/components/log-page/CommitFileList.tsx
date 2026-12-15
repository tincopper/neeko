import { memo, type MouseEvent } from 'react';

import type { CommitFileChange } from '@/features/git/types';
import { cn } from '@/lib/utils';

import type { LogFocusZone } from '../../hooks/log-page/useLogKeyboardNav';
import { splitFilePath } from '../gitlog/commitListUtils';

import { changeBarRatio, fileTypeMarker } from './fileChangeUtils';

export interface CommitFileListProps {
  files: CommitFileChange[];
  activeFilePath: string | null;
  selectedPaths: ReadonlySet<string>;
  focusZone: LogFocusZone;
  onSelectFile: (path: string, multi: boolean) => void;
  onOpenPaths: (paths: string[]) => void;
}

const CommitFileRow = memo(function CommitFileRow({
  file,
  active,
  selected,
  multi,
  onSelect,
  onDoubleClick,
}: {
  file: CommitFileChange;
  active: boolean;
  selected: boolean;
  multi: boolean;
  onSelect: (path: string, multi: boolean) => void;
  onDoubleClick: (path: string) => void;
}) {
  const { name, dir } = splitFilePath(file.path);
  const ratio = changeBarRatio(file);
  return (
    <div
      role="option"
      aria-selected={selected}
      tabIndex={0}
      data-testid={`file-row-${file.path}`}
      title={file.path}
      className={cn(
        'mx-1 flex min-w-0 cursor-pointer items-center gap-1.5 rounded-md px-1.5 py-1 outline-none',
        'hover:bg-bg-hover focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-accent-blue/60',
        active && 'text-text-primary',
        selected && 'bg-accent-blue/10',
        multi && 'ring-1 ring-inset ring-accent-blue/40',
      )}
      onClick={(e: MouseEvent) => onSelect(file.path, e.metaKey || e.ctrlKey)}
      onDoubleClick={() => onDoubleClick(file.path)}
      onKeyDown={(e) => {
        if (e.key === ' ') {
          e.preventDefault();
          onSelect(file.path, false);
        }
      }}
    >
      <span className="inline-flex size-4 shrink-0 items-center justify-center rounded bg-bg-tertiary text-[calc(var(--font-size)-4px)] font-medium leading-none text-accent-blue">
        {fileTypeMarker(file.path)}
      </span>
      <span className="min-w-0 shrink-0 max-w-[45%] truncate text-[calc(var(--font-size)-1px)] text-text-primary">
        {name}
      </span>
      <span className="min-w-0 flex-1 truncate text-[calc(var(--font-size)-2px)] text-text-muted">
        {dir}
      </span>
      <span className="shrink-0 text-[calc(var(--font-size)-2px)] tabular-nums text-accent-green">
        +{file.additions}
      </span>
      <span className="shrink-0 text-[calc(var(--font-size)-2px)] tabular-nums text-accent-red">
        -{file.deletions}
      </span>
      <span
        aria-hidden="true"
        className="flex h-1.5 w-9 shrink-0 overflow-hidden rounded-sm bg-bg-tertiary"
      >
        {ratio.additions > 0 ? (
          <span className="h-full bg-accent-green" style={{ width: `${ratio.additions * 100}%` }} />
        ) : null}
        {ratio.deletions > 0 ? (
          <span className="h-full bg-accent-red" style={{ width: `${ratio.deletions * 100}%` }} />
        ) : null}
      </span>
    </div>
  );
});

/** Changed files list with single / multi selection and double-click diff opening. */
export function CommitFileList({
  files,
  activeFilePath,
  selectedPaths,
  focusZone,
  onSelectFile,
  onOpenPaths,
}: CommitFileListProps) {
  const handleDoubleClick = (path: string) => {
    if (selectedPaths.size > 1 && selectedPaths.has(path)) {
      onOpenPaths(Array.from(selectedPaths));
    } else {
      onOpenPaths([path]);
    }
  };

  if (files.length === 0) {
    return (
      <div
        data-testid="file-list-empty"
        className="flex flex-1 items-center justify-center p-3 text-[calc(var(--font-size)-1px)] text-text-muted"
      >
        No file changes
      </div>
    );
  }

  return (
    <div
      role="listbox"
      aria-label="Changed files"
      aria-multiselectable="true"
      data-testid="commit-file-list"
      data-focus-zone={focusZone}
      className={cn(
        'min-h-0 flex-1 overflow-auto py-1 focus-visible:outline-none',
        focusZone === 'files' && 'ring-1 ring-inset ring-accent-blue/25',
      )}
    >
      {files.map((file) => (
        <CommitFileRow
          key={file.path}
          file={file}
          active={file.path === activeFilePath}
          selected={selectedPaths.has(file.path)}
          multi={selectedPaths.size > 1 && selectedPaths.has(file.path)}
          onSelect={onSelectFile}
          onDoubleClick={handleDoubleClick}
        />
      ))}
    </div>
  );
}
