import { invoke } from '@tauri-apps/api/core';

import type { AuthMethod, Project } from '@/shared/types';
import type { ConnectionProjectInput } from '@/shared/types/connection';
import type { GitInfo } from '@/shared/types/git';
import type { ProjectId } from '@/shared/utils/workspaceRef';

import type { CloneProjectParams, CloneProjectResult } from '../types/clone';

export function addProject(
  path: string,
  agentId?: string | null,
  ide?: string | null,
  avatarColor?: string | null,
): Promise<Project> {
  return invoke<Project>('add_project', { path, agentId, ide, avatarColor });
}

/**
 * 添加连接项目（SSH / WSL）—— 存在性由后端 `project_manager` 建立。
 *
 * 与 `addProject` 的区别只在环境：前端不构造项目对象，只描述「哪个环境 + 哪个路径」。
 */
export function addConnectionProject(input: ConnectionProjectInput): Promise<Project> {
  return invoke<Project>('add_connection_project', {
    name: input.name,
    path: input.path,
    environment: input.environment,
    agentId: input.agentId ?? null,
    ide: input.ide ?? null,
    avatarColor: input.avatarColor ?? null,
    // 只声明「是否记住」：凭据本身在 `environment.auth`（落盘降级由后端执行）
    rememberCredentials: input.rememberCredentials ?? false,
  });
}

/**
 * 写回远程项目的凭据（「输入凭据」成功后的唯一落点）。
 *
 * 凭据只有一份表示：`environment.auth`。`remember` 只决定它是否会被写进
 * `sessions.json`（`false` ⇒ 后端落盘时降级为 `Unset`）。
 *
 * 返回**更新后的项目**：调用方据此换掉 `projectStore.projects` 与 `activeProject`，
 * 而不是自己拼一个「凭据已就绪」的局部状态（那会成为第二份凭据表示）。
 */
export function setRemoteProjectAuth(
  projectId: ProjectId,
  auth: AuthMethod,
  remember: boolean,
): Promise<Project> {
  return invoke<Project>('set_remote_project_auth', { projectId, auth, remember });
}

export function cloneGitProject(params: CloneProjectParams): Promise<CloneProjectResult> {
  return invoke<CloneProjectResult>('clone_git_project', {
    url: params.url,
    destParent: params.destParent,
    name: params.name,
  });
}

export function cancelProjectClone(): Promise<void> {
  return invoke<void>('cancel_project_clone');
}

export function removeProject(projectId: ProjectId): Promise<void> {
  return invoke<void>('remove_project', { projectId });
}

export function listProjects(): Promise<Project[]> {
  return invoke<Project[]>('list_projects');
}

export function getProject(projectId: ProjectId): Promise<Project> {
  return invoke<Project>('get_project', { projectId });
}

export function refreshGitInfo(projectId: ProjectId): Promise<GitInfo> {
  return invoke<GitInfo>('refresh_git_info', { projectId });
}

export function setActiveProject(projectId: ProjectId): Promise<void> {
  return invoke<void>('set_active_project', { projectId });
}

export function getActiveProject(): Promise<string | null> {
  return invoke<string | null>('get_active_project');
}

export function setViewTerminal(projectId: ProjectId): Promise<void> {
  return invoke<void>('set_view_terminal', { projectId });
}

export function setViewDiff(projectId: ProjectId, filePath: string): Promise<void> {
  return invoke<void>('set_view_diff', { projectId, filePath });
}

export function setProjectCollapsed(projectId: ProjectId, collapsed: boolean): Promise<void> {
  return invoke<void>('set_project_collapsed', { projectId, collapsed });
}

export function setProjectColor(projectId: ProjectId, color?: string | null): Promise<void> {
  return invoke<void>('set_project_color', { projectId, color });
}

export function renameProject(projectId: ProjectId, newName: string): Promise<void> {
  return invoke<void>('rename_project', { projectId, newName });
}

export function changeProjectPath(projectId: ProjectId, newPath: string): Promise<void> {
  return invoke<void>('change_project_path', { projectId, newPath });
}

export function reorderProjects(orderedIds: string[]): Promise<void> {
  return invoke<void>('reorder_projects', { orderedIds });
}

// ─── IDE commands ────────────────────────────────────────────────────────────

export function setProjectIde(projectId: ProjectId, ide?: string | null): Promise<void> {
  return invoke<void>('set_project_ide', { projectId, ide });
}

/** Set project-level primary LSP language (null/empty = auto from root markers). */
export function setProjectPrimaryLanguage(
  projectId: ProjectId,
  language?: string | null,
): Promise<void> {
  return invoke<void>('set_project_primary_language', { projectId, language });
}

export function openIde(
  ideCommand: string,
  projectPath: string,
  macAppName?: string | null,
): Promise<void> {
  return invoke<void>('open_ide', { ideCommand, projectPath, macAppName });
}

export function openRemoteIde(
  host: string,
  port: number,
  username: string,
  projectPath: string,
  ide: string,
): Promise<void> {
  return invoke<void>('open_remote_ide', { host, port, username, projectPath, ide });
}

export function openWslIde(distro: string, projectPath: string, ide: string): Promise<void> {
  return invoke<void>('open_wsl_ide', { distro, projectPath, ide });
}
