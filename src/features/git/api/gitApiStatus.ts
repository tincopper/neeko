import { invoke } from '@tauri-apps/api/core';

import type { ProjectId, WorkspaceSession } from '@/shared/utils/workspaceRef';

import type {
  ConflictResolution,
  ConflictStages,
  DiffResult,
  FileDiffStats,
  GitBranchInfo,
  GitInfo,
  WorkspaceActivationEntry,
} from '../types';

// ─── Info / Read operations ──────────────────────────────────────────────────

/**
 * 仓库信息；`null` = **这个目录不是 git 仓库**（合法答案，不是错误）。
 *
 * 后端用 `Ok(None)` 表达它，因此调用方不得把 `null` 当异常记日志 —— 只有 reject
 * 才是查询失败。非 git 项目的 `git_info` 保持 `null`，卡片自然不显示分支。
 */
export function getGitInfo(workspace: WorkspaceSession): Promise<GitInfo | null> {
  return invoke<GitInfo | null>('get_git_info', { workspace });
}

export function getGitBranchInfo(workspace: WorkspaceSession): Promise<GitBranchInfo> {
  return invoke<GitBranchInfo>('get_git_branch_info', { workspace });
}

/**
 * 声明**可见集合**（= 热集合）：这些Workspace应当拥有 push 生产者，集合外的已挂载单元
 * 由后端释放（声明式 reconcile，不是「挂一个踢一个」）。
 *
 * 释放**不作废登记表数据**（C1）：切回该单元读到的是旧值 + 脏位/陈旧窗口触发的重算。
 * 返回值是**逐单元**结局：`ready` 带快照、`pending` = 冷窗口（不是错误）、`failed` =
 * 该单元自己失败（不影响同批其它单元）。
 *
 * 唯一调用方是 `useVisibleWorkspaces`（app 层「当前视图是谁」的唯一发送端）。
 */
export function setVisibleWorkspaces(
  workspaces: WorkspaceSession[],
): Promise<WorkspaceActivationEntry[]> {
  return invoke<WorkspaceActivationEntry[]>('set_visible_workspaces', { workspaces });
}

/**
 * 让后端把一个 worktree 路径归一成 canonical 形态。
 *
 * 路径身份的唯一归一点在后端（红线 8/12），前端不得自己 `realpath`/剥尾分隔符。
 * 用在「从 session 恢复激活单元」：旧 session 里的形态可能与 `git worktree list`
 * 回传的不是同一个字符串而指的却是同一个目录，不归一就会被存活校验误判为已消失。
 */
export function canonicalWorktreePath(projectId: ProjectId, path: string): Promise<string> {
  return invoke<string>('canonical_worktree_path', { projectId, path });
}

export function getUntrackedFiles(workspace: WorkspaceSession, dirPath: string): Promise<string[]> {
  return invoke<string[]>('get_untracked_files', { workspace, dirPath });
}

export function getChangedFilesDiffStats(workspace: WorkspaceSession): Promise<FileDiffStats[]> {
  return invoke<FileDiffStats[]>('get_changed_files_diff_stats', {
    workspace,
  });
}

export function getFileDiff(
  workspace: WorkspaceSession,
  filePath: string,
  collapse?: boolean,
): Promise<DiffResult> {
  return invoke<DiffResult>('get_file_diff', {
    workspace,
    filePath,
    collapse: collapse ?? true,
  });
}

/**
 * 读一个冲突文件的 index unmerged stages（三侧 + 区域）——Diff 面板的冲突视图数据源。
 *
 * **契约（与单文件 diff 三态契约同族）**：该 path 无 unmerged 条目时命令 `Err` ——
 * 语义是「caller 应回退普通 diff」（已解决 / 非冲突路径），**不是错误**（R10）。
 * 消费者 `useConflictStages` 负责把 `Err` 映射为 `notConflicted` 正常收敛态。
 */
export function getConflictStages(
  workspace: WorkspaceSession,
  filePath: string,
): Promise<ConflictStages> {
  return invoke<ConflictStages>('get_conflict_stages', { workspace, filePath });
}

/**
 * 应用一处冲突决议（区域级 / 整文件级）—— 写回工作区并 `git add` 清除 unmerged 标记。
 *
 * 成功后该 path 退出 unmerged set；前端由 `git-status-snapshot` 事件驱动
 * `useConflictStages` 重拉 → 读命令 `Err` → `notConflicted` → 回退普通 diff（正常收敛）。
 */
export function resolveConflict(
  workspace: WorkspaceSession,
  filePath: string,
  resolution: ConflictResolution,
): Promise<void> {
  return invoke<void>('resolve_conflict', { workspace, filePath, resolution });
}
