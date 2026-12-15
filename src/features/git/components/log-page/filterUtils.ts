/** Pure helpers for the Git log panel toolbar filters. */

import type { ParsedRefKind } from '@/features/git/types';

export type DatePreset = 'all' | '24h' | '7d' | '30d' | '1y';

export const DATE_PRESET_OPTIONS: { value: DatePreset; label: string }[] = [
  { value: 'all', label: 'All Dates' },
  { value: '24h', label: 'Last 24 Hours' },
  { value: '7d', label: 'Last 7 Days' },
  { value: '30d', label: 'Last 30 Days' },
  { value: '1y', label: 'Last Year' },
];

const DAY_MS = 86_400_000;

/**
 * Map a date preset to the backend `since` value (ISO string), or `null` for "all".
 * `today` = start of the local day; ranges are exact N * 24h before `now`.
 */
export function datePresetToSince(preset: DatePreset, now: Date = new Date()): string | null {
  if (preset === 'all') return null;
  const days = preset === '24h' ? 1 : preset === '7d' ? 7 : preset === '30d' ? 30 : 365;
  return new Date(now.getTime() - days * DAY_MS).toISOString();
}

/** Trigger label for the date dropdown (`Date All`, `Date 7 Days`, ...). */
export function datePresetTriggerLabel(preset: DatePreset): string {
  switch (preset) {
    case '24h':
      return 'Date 24 Hours';
    case '7d':
      return 'Date 7 Days';
    case '30d':
      return 'Date 30 Days';
    case '1y':
      return 'Date 1 Year';
    default:
      return 'Date All';
  }
}

/** Total counts above this render as `500+ commits`. */
export const COMMIT_COUNT_CAP = 500;

/** Toolbar count label (`12 commits` / `1 commit` / `500+ commits`). */
export function formatCommitCount(total: number): string {
  if (total >= COMMIT_COUNT_CAP) return `${COMMIT_COUNT_CAP}+ commits`;
  return `${total} ${total === 1 ? 'commit' : 'commits'}`;
}

/** Normalize the raw search input for the backend (`null` when blank). */
export function normalizeSearchInput(input: string): string | null {
  const trimmed = input.trim();
  return trimmed === '' ? null : trimmed;
}

/** Normalize the raw path input for the backend (`null` when blank). */
export function normalizePathInput(input: string): string | null {
  const trimmed = input.trim();
  return trimmed === '' ? null : trimmed;
}

/** Human-readable error text from an unknown thrown value. */
export function errorText(err: unknown): string {
  if (err instanceof Error) return err.message;
  if (typeof err === 'string') return err;
  return String(err);
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

/** `YYYY-MM-DD HH:mm` absolute time used by the detail pane. */
export function formatLogAbsoluteTime(ts: string): string {
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return ts;
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

function dayStartMs(d: Date): number {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}

/**
 * Compact relative time for the log rows / detail meta.
 * `Today HH:mm` / `Yesterday HH:mm` / `N days ago`; older commits fall back to absolute time.
 */
export function formatLogRelativeTime(ts: string, now: Date = new Date()): string {
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return ts;
  const time = `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  const dayDiff = Math.round((dayStartMs(now) - dayStartMs(d)) / 86_400_000);
  if (dayDiff === 0 && now.getTime() >= d.getTime()) return `Today ${time}`;
  if (dayDiff === 1) return `Yesterday ${time}`;
  if (dayDiff > 1 && dayDiff < 7) return `${dayDiff} days ago`;
  return formatLogAbsoluteTime(ts);
}

/** Toolbar branch filter: HEAD (current branch), scope presets or a specific ref. */
export type BranchFilter =
  | { kind: 'head' }
  | { kind: 'all' }
  | { kind: 'local' }
  | { kind: 'remote' }
  | { kind: 'ref'; name: string; refKind: 'local' | 'remote' | 'tag' };

export const DEFAULT_BRANCH_FILTER: BranchFilter = { kind: 'head' };

/** Map the UI branch filter to backend query fields (scope flag or explicit revision). */
export function branchFilterQuery(filter: BranchFilter): {
  revision: string | null;
  ref_scope: 'all' | 'local' | 'remote' | null;
} {
  switch (filter.kind) {
    case 'head':
      return { revision: null, ref_scope: null };
    case 'all':
      return { revision: null, ref_scope: 'all' };
    case 'local':
      return { revision: null, ref_scope: 'local' };
    case 'remote':
      return { revision: null, ref_scope: 'remote' };
    case 'ref':
      return { revision: filter.name, ref_scope: null };
  }
}

/** Trigger label (`Branch All` / `Branch Local` / `Branch origin/main` / `Tag v1.0.0`). */
export function branchFilterLabel(filter: BranchFilter): string {
  switch (filter.kind) {
    case 'head':
      return 'Branch HEAD';
    case 'all':
      return 'Branch All';
    case 'local':
      return 'Branch Local';
    case 'remote':
      return 'Branch Remote';
    case 'ref':
      return filter.refKind === 'tag' ? `Tag ${filter.name}` : `Branch ${filter.name}`;
  }
}

/** Stable string key for effects / list reset keys. */
export function branchFilterKey(filter: BranchFilter): string {
  return filter.kind === 'ref' ? `ref:${filter.name}` : filter.kind;
}

export interface DetailRef {
  name: string;
  kind: ParsedRefKind;
}

/** Parse the raw `%D` refs string from `get_commit_detail` into styled pills. */
export function parseDetailRefs(refs: string): DetailRef[] {
  const out: DetailRef[] = [];
  const seen = new Set<string>();
  const push = (name: string, kind: ParsedRefKind) => {
    if (!name || seen.has(name)) return;
    seen.add(name);
    out.push({ name, kind });
  };
  for (const raw of refs.split(',')) {
    const item = raw.trim();
    if (!item) continue;
    if (item === 'HEAD') {
      push('HEAD', 'branch');
      continue;
    }
    const headArrow = item.match(/^HEAD\s*->\s*(.+)$/);
    const target = headArrow ? headArrow[1].trim() : item;
    if (target.startsWith('tag: refs/tags/') || target.startsWith('refs/tags/')) {
      push(target.replace(/^tag:\s*/, '').replace(/^refs\/tags\//, ''), 'tag');
      continue;
    }
    if (target.startsWith('tag: ')) {
      push(target.slice(5).trim(), 'tag');
      continue;
    }
    if (target.startsWith('refs/heads/')) {
      push(target.slice('refs/heads/'.length), 'branch');
      continue;
    }
    if (target.startsWith('refs/remotes/')) {
      push(target.slice('refs/remotes/'.length), 'remote');
      continue;
    }
    if (target.startsWith('refs/tags/')) {
      push(target.slice('refs/tags/'.length), 'tag');
      continue;
    }
    const kind: ParsedRefKind =
      target.startsWith('origin/') || target.startsWith('upstream/') ? 'remote' : 'branch';
    push(target, kind);
  }
  return out;
}

/** Responsive toolbar density: labels collapse to icon-only below the compact breakpoint. */
export type ToolbarDensity = 'expanded' | 'compact';
export const TOOLBAR_COMPACT_BREAKPOINT = 660;

export function toolbarDensityForWidth(width: number): ToolbarDensity {
  return width > 0 && width < TOOLBAR_COMPACT_BREAKPOINT ? 'compact' : 'expanded';
}
