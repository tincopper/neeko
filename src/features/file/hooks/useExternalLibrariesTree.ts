/**
 * External Libraries 合成子树（子任务 4）：快照分组 + 逐层懒加载 + 只读打开。
 *
 * 与工作区文件树解耦（不写 `useFileStore` 的 dirs/expandedDirs，不注册 watcher、
 * 不进工作区文件索引）：工作区行仍由既有 `buildFileTreeView` 组装，本 hook 只产
 * 外部行并追加在树根之后；行身份用绝对路径（目标环境语义），与工作区相对路径不相交。
 *
 * 职责切分（本 hook 只做编排 + 行派生）：
 * - 快照 → 模型 + 重探：`useExternalSnapshotModel`；
 * - 展开态 / 子项缓存 / 选择态：`useExternalTreeExpansion`。
 */
import { useCallback, useMemo, useState } from 'react';

import {
  lspDownloadArchiveSources,
  lspListExternalRootFiles,
  lspReadExternalArchiveEntry,
} from '@/features/lsp/api/lspApi';
import { openExternalReadOnlyFile } from '@/features/quick-open';
import { useNotificationStore } from '@/shared/store/notificationStore';
import type { FileNode, FileTreeViewNode } from '@/shared/types';
import {
  flattenFileTreeView,
  stampSubtreeFingerprint,
  type FlatFileTreeRow,
} from '@/shared/utils/fileTree';
import type { ProjectId } from '@/shared/utils/workspaceRef';

import {
  deriveLanguagesFromDirs,
  EXTERNAL_LIBRARIES_ROOT_ID,
  type ExternalNodeMeta,
} from '../utils/externalLibraryTree';

import { useExternalSnapshotModel } from './useExternalSnapshotModel';
import { useExternalTreeExpansion } from './useExternalTreeExpansion';

export interface UseExternalLibrariesTreeParams {
  projectId: ProjectId | null;
  projectPath: string | null;
  /** 工作区目录缓存（用于从文件扩展名推导语言集合）。 */
  dirs: Record<string, FileNode[]>;
}

export interface ExternalLibrariesTree {
  /** 外部行（顶层 External Libraries + 已展开的库根/目录/文件/归档模块）。 */
  rows: FlatFileTreeRow[];
  /** 路径是否属于外部子树（拦截点击/菜单分流用；身份稳定）。 */
  hasExternal: (path: string) => boolean;
  /** 读取外部节点元数据（身份稳定；无则 undefined）。 */
  getMeta: (path: string) => ExternalNodeMeta | undefined;
  select: (path: string) => void;
  clearSelection: () => void;
  /** 展开/折叠外部节点（禁用节点 no-op；未缓存子项时按目录懒加载）。 */
  toggle: (path: string) => Promise<void>;
  /** 加载失败重试。 */
  retry: (path: string) => Promise<void>;
  /** 丢弃该节点子项缓存并重新列举（右键 Reload）。 */
  reload: (path: string) => Promise<void>;
  /** 重新探测该节点所属语言的外部根（force），装好缺失工具链后的出口。 */
  rescan: (path: string) => Promise<void>;
  /** 全部语言重新探测（顶层节点右键）。 */
  rescanAll: () => Promise<void>;
  /** 只读打开外部文件（带 origin）。 */
  openFile: (path: string) => Promise<void>;
  /**
   * 下载该节点的源码包（IDEA 的 Download Sources）：成功后重新列举父节点，
   * 让源码条目立即可见。失败走通知（不静默）。
   */
  downloadSources: (path: string) => Promise<void>;
  /** 正在下载的节点 id（行内显示进度态）。 */
  downloadingPath: string | null;
}

export function useExternalLibrariesTree({
  projectId,
  projectPath,
  dirs,
}: UseExternalLibrariesTreeParams): ExternalLibrariesTree {
  const [downloadingPath, setDownloadingPath] = useState<string | null>(null);
  const languages = useMemo(() => deriveLanguagesFromDirs(dirs), [dirs]);
  const languagesKey = languages.join(',');
  const { model, rescanLanguages, rescanAll } = useExternalSnapshotModel({
    projectPath,
    languagesKey,
  });

  const listChildren = useCallback(
    (meta: ExternalNodeMeta, subpath: string | undefined) =>
      lspListExternalRootFiles(projectPath ?? '', meta.languageId, meta.rootPath, {
        subpath,
        maxDepth: 1,
        // 树视图显示库内**全部**文件（不只语言源码扩展名）。
        filterExtensions: false,
      }),
    [projectPath],
  );

  const {
    meta,
    getMeta,
    children,
    loadStates,
    expanded,
    selectedPath,
    select,
    clearSelection,
    toggle,
    retry,
    reload,
  } = useExternalTreeExpansion({
    projectPath,
    model,
    resetKey: `${projectPath ?? ''}\u0000${languagesKey}`,
    listChildren,
  });

  const rescan = useCallback(
    async (path: string) => {
      const entry = meta.get(path);
      if (!entry) {
        await rescanAll();
        return;
      }
      await rescanLanguages([entry.languageId]);
    },
    [meta, rescanAll, rescanLanguages],
  );

  const openFile = useCallback(
    async (path: string) => {
      const entry = meta.get(path);
      if (!entry || entry.kind !== 'file' || !projectId || !projectPath) return;
      // 归档叶子：条目在文件系统里不存在，必须经后端落盘后按真实路径打开 ——
      // 落盘布局与定义跳转一致，因此与跳转打开的是**同一个 tab**。
      if (entry.archive) {
        // 门控的 `rootPath`：归档根自身（JDK src.zip）或**归档文件**（Maven `.jar`）。
        // 对嵌套归档，`meta.rootPath` 仍是外层依赖根 —— 必须传归档路径，否则后端
        // 拿到的是目录根（不是归档），打开恒失败。
        const result = await lspReadExternalArchiveEntry(
          projectPath,
          entry.languageId,
          entry.archive.archivePath,
          entry.archive.entryPath,
        );
        await openExternalReadOnlyFile({
          projectId,
          filePath: result.path,
          origin: entry.origin,
        });
        return;
      }
      await openExternalReadOnlyFile({ projectId, filePath: path, origin: entry.origin });
    },
    [meta, projectId, projectPath],
  );

  const downloadSources = useCallback(
    async (path: string) => {
      const entry = meta.get(path);
      const archivePath = entry?.archive?.archivePath;
      if (!entry || !archivePath || !projectPath) return;
      if (downloadingPath) return;
      setDownloadingPath(path);
      try {
        await lspDownloadArchiveSources(projectPath, entry.languageId, archivePath);
        // 两步刷新，顺序有讲究：
        // ① 重新列举**父节点** → 该 jar 从「缺源码（下载图标）」变成「可展开」；
        // ② 自动展开它 → 源码目录直接出现在眼前（IDEA 的交互：下载完立刻能看到）。
        // 只 reload 归档节点不够：行上的下载图标由父层列举决定，不会自己消失。
        if (entry.parentId) await reload(entry.parentId);
        if (!expanded.has(archivePath)) {
          await toggle(archivePath);
        }
      } catch (error) {
        useNotificationStore.getState().addNotification({
          type: 'error',
          title: 'Download Sources',
          message: error instanceof Error ? error.message : String(error),
        });
      } finally {
        setDownloadingPath(null);
      }
    },
    [meta, projectPath, downloadingPath, reload, expanded, toggle],
  );

  // 顶层合成节点 `extlib:root` 不在 meta 侧车表（meta 只收录库根/目录/文件/归档模块），
  // 必须显式纳入外部判定；否则点击会被误分流到工作区树的 toggleDir（无反应）。
  const hasExternal = useCallback(
    (path: string) => path === EXTERNAL_LIBRARIES_ROOT_ID || meta.has(path),
    [meta],
  );

  const rows = useMemo(() => {
    const { topNode, libraryNodes, presetChildren } = model;
    if (!topNode) return [];
    const assemble = (base: FileTreeViewNode): FileTreeViewNode => {
      const isExpanded = expanded.has(base.path);
      const childBases = isExpanded
        ? base.path === EXTERNAL_LIBRARIES_ROOT_ID
          ? libraryNodes
          : (children.get(base.path) ?? presetChildren.get(base.path) ?? [])
        : [];
      const node: FileTreeViewNode = {
        ...base,
        children: childBases.map(assemble),
        is_expanded: isExpanded || undefined,
        is_selected: selectedPath === base.path || undefined,
        dir_state: loadStates.get(base.path) ?? undefined,
        // 下载中标记：行内显示 spinner（否则点击后毫无反馈，用户不知道有没有生效）。
        external: base.external?.downloadSources
          ? { ...base.external, downloading: downloadingPath === base.path }
          : base.external,
      };
      return stampSubtreeFingerprint(node);
    };
    return flattenFileTreeView([assemble(topNode)]);
  }, [model, expanded, children, loadStates, selectedPath, downloadingPath]);

  return {
    rows,
    hasExternal,
    getMeta,
    select,
    clearSelection,
    toggle,
    retry,
    reload,
    rescan,
    rescanAll,
    openFile,
    downloadSources,
    downloadingPath,
  };
}
