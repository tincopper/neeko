import { invoke } from '@tauri-apps/api/core';

import type { WorkspaceSession } from '@/shared/utils/workspaceRef';

import type { CommitResult, PushOutcome } from '../types';

// ─── Staging ─────────────────────────────────────────────────────────────────

export function stageFiles(workspace: WorkspaceSession, filePaths: string[]): Promise<void> {
  return invoke<void>('stage_files', { workspace, filePaths });
}

export function unstageFiles(workspace: WorkspaceSession, filePaths: string[]): Promise<void> {
  return invoke<void>('unstage_files', { workspace, filePaths });
}

export function discardFiles(workspace: WorkspaceSession, filePaths: string[]): Promise<void> {
  return invoke<void>('discard_files', { workspace, filePaths });
}

// ─── Remote operations ───────────────────────────────────────────────────────

export function fetch(
  workspace: WorkspaceSession,
  consoleRunId?: string | null,
): Promise<PushOutcome> {
  return invoke<PushOutcome>('fetch', {
    workspace,
    consoleRunId: consoleRunId ?? null,
  });
}

export function pull(
  workspace: WorkspaceSession,
  consoleRunId?: string | null,
): Promise<PushOutcome> {
  return invoke<PushOutcome>('pull', {
    workspace,
    consoleRunId: consoleRunId ?? null,
  });
}

export function push(
  workspace: WorkspaceSession,
  setUpstream?: boolean,
  consoleRunId?: string | null,
): Promise<PushOutcome> {
  return invoke<PushOutcome>('push', {
    workspace,
    // 默认 false 而非 undefined：后端收 Option<bool>，undefined → None 与 false 语义不同
    setUpstream: setUpstream ?? false,
    consoleRunId: consoleRunId ?? null,
  });
}

export function fetchWithCredentials(
  workspace: WorkspaceSession,
  username: string,
  password: string,
  consoleRunId?: string | null,
): Promise<PushOutcome> {
  return invoke<PushOutcome>('fetch_with_credentials', {
    workspace,
    username,
    password,
    consoleRunId: consoleRunId ?? null,
  });
}

export function pullWithCredentials(
  workspace: WorkspaceSession,
  username: string,
  password: string,
  consoleRunId?: string | null,
): Promise<PushOutcome> {
  return invoke<PushOutcome>('pull_with_credentials', {
    workspace,
    username,
    password,
    consoleRunId: consoleRunId ?? null,
  });
}

export function pushWithCredentials(
  workspace: WorkspaceSession,
  setUpstream: boolean,
  username: string,
  password: string,
  consoleRunId?: string | null,
): Promise<PushOutcome> {
  return invoke<PushOutcome>('push_with_credentials', {
    workspace,
    setUpstream,
    username,
    password,
    consoleRunId: consoleRunId ?? null,
  });
}

export function pushBranch(
  workspace: WorkspaceSession,
  branchName: string,
  consoleRunId?: string | null,
): Promise<PushOutcome> {
  return invoke<PushOutcome>('push_branch', {
    workspace,
    branchName,
    consoleRunId: consoleRunId ?? null,
  });
}

export function pushBranchWithCredentials(
  workspace: WorkspaceSession,
  branchName: string,
  username: string,
  password: string,
  consoleRunId?: string | null,
): Promise<PushOutcome> {
  return invoke<PushOutcome>('push_branch_with_credentials', {
    workspace,
    branchName,
    username,
    password,
    consoleRunId: consoleRunId ?? null,
  });
}

export function commitFiles(
  workspace: WorkspaceSession,
  filePaths: string[],
  message: string,
  consoleRunId?: string | null,
): Promise<CommitResult> {
  return invoke<CommitResult>('commit_files', {
    workspace,
    filePaths,
    message,
    consoleRunId: consoleRunId ?? null,
  });
}

/**
 * Cancel the in-flight git sync operation (push / fetch / pull / commit).
 *
 * `consoleRunId` 限定取消目标：与后端单飞槽里的 run id 匹配才生效，避免用陈旧的
 * 仓库 run id 误取消另一个仓库正在跑的操作。幂等：没有在跑的操作时 no-op。
 */
export function cancelGitSync(consoleRunId?: string | null): Promise<void> {
  return invoke<void>('cancel_git_sync', { consoleRunId: consoleRunId ?? null });
}

// ─── Commit message generation ───────────────────────────────────────────────

export function generateCommitMessage(
  workspace: WorkspaceSession,
  agentId: string,
  filePaths: string[],
): Promise<string> {
  // 命令由后端 `AgentManager` 的生效配置决定（已合并内置覆盖层），
  // 前端不再传覆盖值 —— 那份副本是「设置页改了终端不生效」的根源之一。
  return invoke<string>('generate_commit_message', {
    workspace,
    agentId,
    filePaths,
  });
}

// ─── Remote utilities ────────────────────────────────────────────────────────

export function getRemoteHomeDir(
  host: string,
  port: number,
  username: string,
  auth:
    | { Password: string }
    | { KeyFile: string }
    | { KeyFileWithPassphrase: { key_path: string; passphrase: string } },
): Promise<string> {
  return invoke<string>('get_remote_home_dir', { host, port, username, auth });
}
