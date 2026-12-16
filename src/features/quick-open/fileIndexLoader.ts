/**
 * 工作区文件索引 loader（唯一缓存 + in-flight 去重点）。
 *
 * 索引来源与 Quick Open 同源：`read_dir_tree(workspace, null, 12)` → `flattenFilePaths`
 * （路径为 workspace 相对、`/` 分隔）。Quick Open 每次打开用 `refresh: true` 重拉；
 * console 链接解析懒加载并复用缓存（同一 workspace 只读一次）。
 */
import { readDirTree } from '@/features/file/api/fileApi';
import { activeWorkspaceSession } from '@/shared/store/workspaceStore';
import type { ProjectId, WorkspaceSession } from '@/shared/utils/workspaceRef';

import { flattenFilePaths } from './fileIndex';

/** 与 Quick Open 既有深度一致（更深文件不在索引内 → 裸文件名不可解析，安全降级）。 */
const FILE_INDEX_MAX_DEPTH = 12;

const indexCache = new Map<string, Promise<string[]>>();

export function loadWorkspaceFileIndex(
  workspace: WorkspaceSession,
  options?: { refresh?: boolean },
): Promise<string[]> {
  const key = workspace.key;
  if (!options?.refresh) {
    const cached = indexCache.get(key);
    if (cached) return cached;
  }
  const pending = readDirTree(workspace, null, FILE_INDEX_MAX_DEPTH)
    .then(({ nodes }) => flattenFilePaths(nodes))
    .catch((error) => {
      console.warn('[quick-open] failed to load file index', error);
      return [];
    });
  indexCache.set(key, pending);
  return pending;
}

/** 项目当前激活 Workspace 的文件索引（跨 Local/WSL/SSH 经 WorkspaceSession 寻址）。 */
export function loadProjectFileIndex(
  projectId: ProjectId,
  options?: { refresh?: boolean },
): Promise<string[]> {
  return loadWorkspaceFileIndex(activeWorkspaceSession(projectId), options);
}

/** 测试隔离用：清空模块级缓存。 */
export function clearWorkspaceFileIndexCache(): void {
  indexCache.clear();
}

/**
 * 按 basename 唯一匹配索引条目：恰有一条时返回其 workspace 相对路径，否则 null
 * （无匹配 / 同名多义都不生成链接，避免跳错文件）。
 */
export function matchUniqueByBasename(paths: readonly string[], name: string): string | null {
  let found: string | null = null;
  for (const path of paths) {
    const cut = path.lastIndexOf('/');
    const base = cut >= 0 ? path.slice(cut + 1) : path;
    if (base !== name) continue;
    if (found !== null && found !== path) return null;
    found = path;
  }
  return found;
}
