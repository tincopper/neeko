import type { ParsedRef } from './refs';

export interface CommitEntry {
  hash: string;
  short_hash: string;
  author: string;
  timestamp: string;
  message: string;
  refs: string;
  parents: string[];
  /** 结构化 refs 分类（仅 branch/remote/tag/stash；tool refs 已由后端过滤） */
  refs_list?: ParsedRef[];
}

/** `git reset` mode for "Reset Current Branch to Here...". */
export type ResetMode = 'soft' | 'mixed' | 'hard';

export interface StashEntry {
  selector: string;
  hash: string;
  message: string;
  branch: string;
  timestamp: string;
}

export interface CommitDetail {
  hash: string;
  short_hash: string;
  author: string;
  email: string;
  timestamp: string;
  message: string;
  parents: string[];
  refs: string;
}

export interface CommitFileChange {
  path: string;
  status: string;
  additions: number;
  deletions: number;
}

export interface CommitLogQuery {
  revision: string | null;
  /** Branch scope selector (`all` / `local` / `remote`); mutually exclusive with revision. */
  ref_scope?: 'all' | 'local' | 'remote' | null;
  search: string | null;
  author: string | null;
  since: string | null;
  until: string | null;
  path: string | null;
  skip: number;
  limit: number;
}

export interface CommitLogPage {
  commits: CommitEntry[];
  total: number;
  has_more: boolean;
}

export interface CommitLogFilterOptions {
  authors: string[];
  current_author?: string | null;
  paths?: string[];
}

export interface CommitResult {
  success: boolean;
  hash: string;
  message: string;
}

export interface StashActionResult {
  success: boolean;
  message: string;
}
