/** Pure helpers for the commit detail file-change list. */

import type { CommitFileChange } from '@/features/git/types';

export interface FileChangeSummary {
  count: number;
  additions: number;
  deletions: number;
}

export function summarizeFileChanges(files: CommitFileChange[]): FileChangeSummary {
  return files.reduce<FileChangeSummary>(
    (acc, f) => ({
      count: acc.count + 1,
      additions: acc.additions + f.additions,
      deletions: acc.deletions + f.deletions,
    }),
    { count: 0, additions: 0, deletions: 0 },
  );
}

/**
 * Relative add/remove split for the mini change bar (values in 0..1).
 * When a file has no line changes both sides are 0 (caller renders a neutral bar).
 */
export function changeBarRatio(file: Pick<CommitFileChange, 'additions' | 'deletions'>): {
  additions: number;
  deletions: number;
} {
  const total = file.additions + file.deletions;
  if (total <= 0) return { additions: 0, deletions: 0 };
  return {
    additions: file.additions / total,
    deletions: file.deletions / total,
  };
}

/** Short text marker for the file-type badge (TS / JS / # / ≡ ...). */
export function fileTypeMarker(filePath: string): string {
  const normalized = filePath.replace(/\\/g, '/');
  const base = normalized.slice(normalized.lastIndexOf('/') + 1);
  const lower = base.toLowerCase();
  if (lower === 'dockerfile') return 'D';
  if (lower === 'makefile') return 'MK';
  const dot = lower.lastIndexOf('.');
  if (dot < 0) return '≡';
  const ext = lower.slice(dot + 1);
  switch (ext) {
    case 'ts':
    case 'tsx':
      return 'TS';
    case 'js':
    case 'jsx':
    case 'mjs':
    case 'cjs':
      return 'JS';
    case 'rs':
      return 'RS';
    case 'py':
      return 'PY';
    case 'go':
      return 'GO';
    case 'java':
    case 'kt':
      return '#';
    case 'json':
      return '{}';
    case 'md':
      return 'MD';
    case 'css':
    case 'scss':
      return 'CS';
    case 'html':
      return '<>';
    case 'yml':
    case 'yaml':
      return 'Y';
    case 'toml':
      return 'TO';
    case 'sh':
      return '$';
    default:
      return '≡';
  }
}
