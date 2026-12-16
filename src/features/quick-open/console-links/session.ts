/**
 * Console 路径链接的**校验 / 动作层**（`ConsoleLinkSession` 的生产实现）。
 *
 * 职责：把纯解析层给出的原始 `path/line/column` 解析成可打开的文件：
 * 1. 归一（`fileRef` 唯一所有者：`canonicalFsPath` / `relativeToRootOrNull`）；
 * 2. 工作区内路径走 `readFileStat` 存在性校验（WorkspaceSession 寻址，Local/WSL/SSH 通用，
 *    强制 `InProject` scope）；工作区外绝对路径走 `probeExternalFile` 校验，存在则标记
 *    `readOnly: true`（VS Code 式只读打开）；
 * 3. 裸文件名（如 Java 栈 `Foo.java:21`）经工作区文件索引唯一 basename 匹配；
 * 4. 打开复用 `openProjectFile` / `openExternalReadOnlyFile`（tab 复用 / `navigateGoal` /
 *    语言扩展屏障 / recent files）。
 */
import { probeExternalFile, revealInFileManager } from '@/features/file/api/fileApi';
import { readFileStat } from '@/shared/api/fileBytes';
import { activeWorkspaceRootOf, activeWorkspaceSession } from '@/shared/store/workspaceStore';
import type {
  ConsoleLinkSession,
  ConsoleLinkSpan,
  ResolvedConsoleLink,
} from '@/shared/utils/console-links/types';
import { canonicalFsPath, relativeToRootOrNull } from '@/shared/utils/fileRef';
import type { ProjectId, WorkspaceSession } from '@/shared/utils/workspaceRef';

import { loadWorkspaceFileIndex, matchUniqueByBasename } from '../fileIndexLoader';
import { openExternalReadOnlyFile, openProjectFile } from '../openFile';

const MAX_RESOLVE_CACHE_ENTRIES = 500;

export interface ConsoleLinkSessionContext {
  projectId: ProjectId;
  /** 项目主仓根（workspace 根缺失时的回落基准）；与 `WorkspaceSession` 同源于调用方。 */
  projectPath?: string;
}

function isBareFilename(path: string): boolean {
  return !path.includes('/') && !path.includes('\\');
}

/** 原始路径是否为绝对形态（相对路径不得当作外部文件消费）。 */
function isAbsoluteRawPath(path: string): boolean {
  return path.startsWith('/') || /^[A-Za-z]:[\\/]/.test(path);
}

async function resolveInWorkspace(
  workspace: WorkspaceSession,
  root: string,
  span: ConsoleLinkSpan,
): Promise<ResolvedConsoleLink | null> {
  if (!span.path) return null;

  let relPath: string;
  let absolutePath: string;

  if (isBareFilename(span.path)) {
    // 无目录裸文件名必须带行号（防把日志里的 `foo.bar` 误判为文件），且索引唯一匹配。
    if (span.line === undefined) return null;
    const paths = await loadWorkspaceFileIndex(workspace);
    const matched = matchUniqueByBasename(paths, span.path);
    if (!matched) return null;
    relPath = matched;
    absolutePath = canonicalFsPath(root, matched);
  } else {
    absolutePath = canonicalFsPath(root, span.path);
    const relative = relativeToRootOrNull(root, absolutePath);
    if (relative) {
      relPath = relative;
    } else if (isAbsoluteRawPath(span.path)) {
      // 工作区外绝对路径（如 Go 标准库 / JDK 缓存）：VS Code 式只读打开。
      // 目标环境（Local/WSL/SSH）由 WorkspaceSession 解析；不存在/目录不生成链接。
      const exists = await probeExternalFile(workspace, absolutePath);
      if (!exists) return null;
      return {
        filePath: absolutePath,
        absolutePath,
        line: span.line,
        column: span.column,
        readOnly: true,
      };
    } else {
      return null;
    }
  }

  try {
    await readFileStat(workspace, relPath);
  } catch {
    // 不存在 / 越界 / 传输失败：不生成可点击跳转。
    return null;
  }

  return {
    filePath: relPath,
    absolutePath,
    line: span.line,
    column: span.column,
  };
}

export function createConsoleLinkSession(ctx: ConsoleLinkSessionContext): ConsoleLinkSession {
  const { projectId, projectPath = '' } = ctx;
  const cache = new Map<string, Promise<ResolvedConsoleLink | null>>();

  const remember = (
    key: string,
    pending: Promise<ResolvedConsoleLink | null>,
  ): Promise<ResolvedConsoleLink | null> => {
    if (cache.size >= MAX_RESOLVE_CACHE_ENTRIES) {
      const oldest = cache.keys().next().value;
      if (oldest !== undefined) cache.delete(oldest);
    }
    cache.set(key, pending);
    return pending;
  };

  return {
    resolve: (span) => {
      // 每次 resolve 取当前激活单元：面板存活期间切 worktree 仍落正确键空间/根。
      const workspace = activeWorkspaceSession(projectId);
      const root = activeWorkspaceRootOf(projectId, projectPath);
      if (!root) return Promise.resolve(null);
      const key = `${workspace.key}\0${span.path}\0${span.line ?? ''}\0${span.column ?? ''}`;
      const cached = cache.get(key);
      if (cached) return cached;
      const pending = resolveInWorkspace(workspace, root, span).catch((error) => {
        console.error('[console-links] resolve failed', error);
        return null;
      });
      return remember(key, pending);
    },

    activate: (link) =>
      link.readOnly
        ? openExternalReadOnlyFile({
            projectId,
            filePath: link.filePath,
            line: link.line,
            column: link.column,
          })
        : openProjectFile({
            projectId,
            filePath: link.filePath,
            line: link.line,
            column: link.column,
          }),

    reveal: (link) => {
      void revealInFileManager(link.absolutePath).catch((error) => {
        console.error(`[console-links] failed to reveal '${link.absolutePath}':`, error);
      });
    },
  };
}
