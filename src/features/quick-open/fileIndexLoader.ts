/**
 * 工作区文件索引 loader（唯一缓存 + in-flight 去重点）。
 *
 * 索引来源与 Quick Open 同源：`read_dir_tree(workspace, null, 12)` → `flattenFilePaths`
 * （路径为 workspace 相对、`/` 分隔）。Quick Open 每次打开用 `refresh: true` 重拉；
 * console 链接解析懒加载并复用缓存（同一 workspace 只读一次）。
 */
import { readDirTree } from '@/features/file/api/fileApi';
import { getLspLanguageId } from '@/features/lsp/api/languageMap';
import { lspListExternalRootFiles } from '@/features/lsp/api/lspApi';
import { useExternalRootsStore } from '@/features/lsp/store/externalRootsStore';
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
  externalIndexCache.clear();
}

// ── 外部根文件索引（Quick Open 懒加载）─────────────────────────────────────

/** 外部根文件条目（Quick Open 展示与只读打开用）。 */
export interface ExternalFileEntry {
  /** 目标环境内绝对路径。 */
  path: string;
  /** 所属根 label（GOROOT / Module Cache / Cargo Registry …）。 */
  label: string;
  /** 所属根路径（origin.rootPath）。 */
  rootPath: string;
  /** 根分类（origin.kind）。 */
  kind: 'sdkStdlib' | 'dependencyCache' | 'archive';
}

const externalIndexCache = new Map<string, Promise<ExternalFileEntry[]>>();

/** 测试隔离用：清空外部索引缓存。 */
export function clearExternalFileIndexCache(): void {
  externalIndexCache.clear();
}

/**
 * 外部根文件懒索引（每项目缓存一次；失败不缓存以便下次重试）。
 *
 * 语言集合从项目文件索引的扩展名经既有语言映射（`getLspLanguageId`）推导，
 * 不另建语言表。可列范围：SdkStdlib 根全量；DependencyCache 只列依赖条目
 * （DependencyCache 根整体与 Archive 根不进 Quick Open）。单根列举失败跳过，
 * 整批失败（快照拉取失败等）降级为空列表，不阻塞项目文件搜索。
 */
export function loadExternalFileIndex(
  projectId: ProjectId,
  projectPath: string,
  projectFiles: readonly string[],
): Promise<ExternalFileEntry[]> {
  const cached = externalIndexCache.get(projectId);
  if (cached) return cached;

  const pending = (async () => {
    const languages = new Set<string>();
    for (const file of projectFiles) {
      const lid = getLspLanguageId(file);
      if (lid) languages.add(lid);
    }
    const entries: ExternalFileEntry[] = [];
    const seenRoots = new Set<string>();
    let degraded = false;
    for (const languageId of languages) {
      const snapshot = await useExternalRootsStore.getState().ensure(projectPath, languageId);
      if (!snapshot) {
        degraded = true;
        continue;
      }
      const listable = [
        ...snapshot.roots.filter((r) => r.available && r.kind === 'sdkStdlib'),
        ...snapshot.entries.filter((r) => r.available && r.kind === 'dependencyCache'),
      ];
      for (const root of listable) {
        if (seenRoots.has(root.path)) continue;
        seenRoots.add(root.path);
        try {
          const listing = await lspListExternalRootFiles(projectPath, languageId, root.path);
          for (const file of listing.files) {
            entries.push({ path: file, label: root.label, rootPath: root.path, kind: root.kind });
          }
        } catch {
          // 单根失败（远程超时 / 目录消失）不拖垮整批；其余根仍可搜索。
        }
      }
    }
    if (degraded) externalIndexCache.delete(projectId);
    return entries;
  })().catch((error) => {
    console.warn('[quick-open] failed to load external file index', error);
    externalIndexCache.delete(projectId);
    return [];
  });
  externalIndexCache.set(projectId, pending);
  return pending;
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
