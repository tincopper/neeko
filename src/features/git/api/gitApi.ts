import { invoke } from '@tauri-apps/api/core';

import type { ProjectId, WorkspaceSession } from '@/shared/utils/workspaceRef';

import type { GitStatusSnapshot } from '../types';

export * from './gitApiBranch';
export * from './gitApiHistory';
export * from './gitApiPr';
export * from './gitApiStatus';
export * from './gitApiSync';
export type { PushOutcome } from '../types';

// `get_workspace_status` 的 invoke 出口被 check_workspace_identity 白名单钉在本文件；
// Worktree 段的 `worktreePath` 形参由 check_workspace_session_addressing 在本文件校验。
// 其余实现按域拆在同级 gitApi*.ts，经上方 re-export 保持公开面不变。

// ─── Worktree ────────────────────────────────────────────────────────────────

export function createWorktree(
  projectId: ProjectId,
  worktreePath: string,
  branchName: string,
  newBranch: boolean,
): Promise<void> {
  return invoke<void>('create_worktree', { projectId, worktreePath, branchName, newBranch });
}

export function removeWorktree(projectId: ProjectId, worktreePath: string): Promise<void> {
  return invoke<void>('remove_worktree', { projectId, worktreePath });
}

export function renameWorktree(
  projectId: ProjectId,
  oldPath: string,
  newPath: string,
): Promise<void> {
  return invoke<void>('rename_worktree', { projectId, oldPath, newPath });
}

export function isWorktreeDirty(projectId: ProjectId, worktreePath: string): Promise<boolean> {
  return invoke<boolean>('is_worktree_dirty', { projectId, worktreePath });
}

/**
 * 读取某**Workspace**的权威 status（主仓与 worktree 同一条路径、同一种载荷）。
 *
 * 取代旧的 `get_worktree_changed_files` + `ChangedFilesPayload{version: 0}`：那张无版本
 * 语义的口子使前端 gate 只能恒放行，pull 结果与 push 快照在同一槽后到者胜（串数据）。
 * 命令失败 = 该单元状态**未知**，调用方不得把错误当「无变更」。
 */
export function getWorkspaceStatus(workspace: WorkspaceSession): Promise<GitStatusSnapshot> {
  return invoke<GitStatusSnapshot>('get_workspace_status', { workspace });
}
