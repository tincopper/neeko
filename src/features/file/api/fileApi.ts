import { invoke } from '@tauri-apps/api/core';

import { DirTreeResult, FileContent } from '@/shared/types';
import { WorkspaceSession } from '@/shared/utils/workspaceRef';

export function revealInFileManager(path: string): Promise<void> {
  return invoke<void>('reveal_in_file_manager', { path });
}

/** 存在性探测（O(1) stat，不读内容）：任务命令构造等前端逻辑用。 */
export function fileExists(path: string): Promise<boolean> {
  return invoke<boolean>('file_exists', { path });
}

/**
 * 探测工作区外的绝对路径是否为可读普通文件（Console/Debug 链接校验，不读内容）。
 * 目标环境（Local/WSL/SSH）由 `workspace` 解析，仅接受绝对路径。
 */
export function probeExternalFile(workspace: WorkspaceSession, filePath: string): Promise<boolean> {
  return invoke<boolean>('probe_external_file', { workspace, filePath });
}

/**
 * 只读读取工作区外的绝对路径（Console/Debug 外部源文件跳转）。
 * 上限 512 KiB；二进制/不存在/非绝对路径由后端拒绝。
 */
export function readExternalFileContent(
  workspace: WorkspaceSession,
  filePath: string,
): Promise<FileContent> {
  return invoke<FileContent>('read_external_file_content', { workspace, filePath });
}

// ── 文件读写：地址是一个 `WorkspaceSession` 值对象（首个参数，**必填**）────────────
//
// `worktreePath === null` = 主 checkout。后端由 `resolve_workspace_target` 唯一解析出工作树根，
// 调用方不传「任意 root 路径」—— 那把同一份身份变成了散参，且在 worktree 场景下默认值恒错。

// 二进制字节（图片 / PDF）不在本模块：那是跨域基础通道，唯一入口在
// `@/shared/api/fileBytes`（shared 不得反向依赖 features）。本模块只保留文本与目录命令。

export function readFileContent(
  workspace: WorkspaceSession,
  filePath: string,
): Promise<FileContent> {
  return invoke<FileContent>('read_file_content', { workspace, filePath });
}

export function readDirTree(
  workspace: WorkspaceSession,
  subPath?: string | null,
  maxDepth?: number | null,
): Promise<DirTreeResult> {
  return invoke<DirTreeResult>('read_dir_tree', {
    workspace,
    subPath: subPath ?? null,
    maxDepth: maxDepth ?? null,
  });
}

export function createNewFile(workspace: WorkspaceSession, filePath: string): Promise<void> {
  return invoke<void>('create_new_file', { workspace, filePath });
}

export function createDirectory(workspace: WorkspaceSession, dirPath: string): Promise<void> {
  return invoke<void>('create_directory', { workspace, dirPath });
}

export function deletePath(workspace: WorkspaceSession, path: string): Promise<void> {
  return invoke<void>('delete_path', { workspace, path });
}

/**
 * 一次成功 Rename 的**结果**（与后端 `RenameOutcome` 同形，snake_case 直传）。
 *
 * 路径是**工作区相对**形态（与请求的 `path` 同字母表）：前端要的
 * `FileRenamePlan { root, oldPath, newPath, recursive }` 由它按既有 FileRef 规则拼，
 * 后端不替前端铸造身份（红线 12）。
 */
export interface RenamePathResult {
  /** 改名前的工作区相对路径。 */
  old_path: string;
  /** 改名后的工作区相对路径（同目录，新名字）。 */
  new_path: string;
  /** 源是否为目录（目录改名会带走全部后代 tab）。 */
  was_dir: boolean;
  /** 随改名迁移的断点行数（`0` = 该路径没有断点）。 */
  breakpoints_migrated: number;
}

/**
 * 文件 / 目录改名（同目录内改名）。
 *
 * 后端把「文件系统搬目录项 + DAP 断点路径迁移」收进同一次调用：成功返回结构化结果，
 * 失败（目标已存在 = `Conflict`、源不存在 = `NotFound`）时**什么都没改** —— 调用方因此
 * 可以安全地不迁移任何前端资源地址。
 */
export function renamePath(
  workspace: WorkspaceSession,
  path: string,
  newName: string,
): Promise<RenamePathResult> {
  return invoke<RenamePathResult>('rename_path', { workspace, path, newName });
}

export function saveNewFile(
  workspace: WorkspaceSession,
  directory: string,
  filename: string,
  content: string,
): Promise<string> {
  return invoke<string>('save_new_file', { workspace, directory, filename, content });
}

export function writeFileContent(
  workspace: WorkspaceSession,
  filePath: string,
  content: string,
): Promise<void> {
  return invoke<void>('write_file_content', { workspace, filePath, content });
}
