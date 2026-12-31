import { invoke } from '@tauri-apps/api/core';

import type { WorkspaceSession } from '@/shared/utils/workspaceRef';

import type {
  AheadBehind,
  CommitDetail,
  CommitEntry,
  CommitFileChange,
  CommitLogFilterOptions,
  CommitLogPage,
  CommitLogQuery,
  DiffResult,
  GitBlameLine,
  GitRefTree,
  StashActionResult,
  StashEntry,
} from '../types';

// ─── Commit log / history ────────────────────────────────────────────────────

/**
 * 读取单文件的逐行 Git blame（编辑器行尾作者注释的唯一数据源）。
 *
 * 返回空数组 = 该文件没有可归属的行（未跟踪 / 尚无提交）；调用方按「无归属」隐藏，
 * 不当错误。参数是该 Workspace 单元的相对路径（主仓 / worktree 各自成立）。
 */
export function getFileBlame(
  workspace: WorkspaceSession,
  filePath: string,
): Promise<GitBlameLine[]> {
  return invoke<GitBlameLine[]>('get_file_blame', { workspace, filePath });
}

export function getCommitLog(
  workspace: WorkspaceSession,
  count: number,
  skip?: number | null,
): Promise<CommitEntry[]> {
  return invoke<CommitEntry[]>('get_commit_log', { workspace, count, skip });
}

export function getGitRefTree(workspace: WorkspaceSession): Promise<GitRefTree> {
  return invoke<GitRefTree>('get_git_ref_tree', { workspace });
}

export function queryCommitLog(
  workspace: WorkspaceSession,
  query: CommitLogQuery,
): Promise<CommitLogPage> {
  return invoke<CommitLogPage>('query_commit_log', { workspace, query });
}

export function getGitLogFilterOptions(
  workspace: WorkspaceSession,
  revision?: string | null,
): Promise<CommitLogFilterOptions> {
  return invoke<CommitLogFilterOptions>('get_git_log_filter_options', {
    workspace,
    revision: revision ?? null,
  });
}

export function getCommitBranches(
  workspace: WorkspaceSession,
  commitHash: string,
): Promise<string[]> {
  return invoke<string[]>('get_commit_branches', { workspace, commitHash });
}

export function getCommitDetail(
  workspace: WorkspaceSession,
  commitHash: string,
): Promise<CommitDetail> {
  return invoke<CommitDetail>('get_commit_detail', { workspace, commitHash });
}

export function getCommitFiles(
  workspace: WorkspaceSession,
  commitHash: string,
): Promise<CommitFileChange[]> {
  return invoke<CommitFileChange[]>('get_commit_files', { workspace, commitHash });
}

export function getCommitFileDiff(
  workspace: WorkspaceSession,
  commitHash: string,
  filePath: string,
  collapse?: boolean,
): Promise<DiffResult> {
  return invoke<DiffResult>('get_commit_file_diff', {
    workspace,
    commitHash,
    filePath,
    collapse: collapse ?? true,
  });
}

export function getAheadBehind(workspace: WorkspaceSession): Promise<AheadBehind> {
  return invoke<AheadBehind>('get_ahead_behind', { workspace });
}

export function getStashList(workspace: WorkspaceSession): Promise<StashEntry[]> {
  return invoke<StashEntry[]>('get_stash_list', { workspace });
}

export function getStashFiles(
  workspace: WorkspaceSession,
  selector: string,
): Promise<CommitFileChange[]> {
  return invoke<CommitFileChange[]>('get_stash_files', { workspace, selector });
}

export function getStashFileDiff(
  workspace: WorkspaceSession,
  selector: string,
  filePath: string,
  collapse?: boolean,
): Promise<DiffResult> {
  return invoke<DiffResult>('get_stash_file_diff', {
    workspace,
    selector,
    filePath,
    collapse: collapse ?? true,
  });
}

export function stashApply(
  workspace: WorkspaceSession,
  selector: string,
): Promise<StashActionResult> {
  return invoke<StashActionResult>('stash_apply', { workspace, selector });
}

export function stashPop(
  workspace: WorkspaceSession,
  selector: string,
): Promise<StashActionResult> {
  return invoke<StashActionResult>('stash_pop', { workspace, selector });
}
