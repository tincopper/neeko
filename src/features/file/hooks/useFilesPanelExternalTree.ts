/**
 * FilesPanel 的外部库接线（薄封装）：组合工作区行与外部行，并把点击/
 * 重试/菜单回调按「是否外部路径」分流。回调经 ref 读取最新实现 → 身份稳定，
 * 不击穿 FileTreeRow 的 memo 比较器。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import type { ContextMenuItem } from '@/shared/components/ContextMenu';
import { useCopyToClipboard } from '@/shared/hooks/useCopyToClipboard';
import { useProjectStore } from '@/shared/store/projectStore';
import type { FileNode } from '@/shared/types';
import type { FlatFileTreeRow } from '@/shared/utils/fileTree';
import type { ProjectId } from '@/shared/utils/workspaceRef';

import { buildExternalContextMenuItems } from '../utils/externalLibraryContextMenu';
import { EXTERNAL_LIBRARIES_ROOT_ID } from '../utils/externalLibraryTree';

import { useExternalLibrariesTree } from './useExternalLibrariesTree';

export function useFilesPanelExternalTree(params: {
  projectId: ProjectId | null;
  projectPath: string | null;
  dirs: Record<string, FileNode[]>;
  rows: FlatFileTreeRow[];
  onSelectFile: (filePath: string) => void;
  onSelectNode: (path: string, isDir: boolean) => void;
  onToggleDir: (path: string) => void | Promise<void>;
  onRetryDir: (path: string) => void | Promise<void>;
  onContextMenu: (position: { x: number; y: number }, node: FileNode) => void;
  /** 在系统文件管理器中显示（仅 Local；外部路径传绝对路径）。 */
  onRevealInExplorer?: (absolutePath: string) => void;
  /** 项目类型（决定 Reveal 是否可用）。 */
  projectType?: 'Local' | 'Wsl' | 'Remote' | null;
}) {
  const { projectId, projectPath, dirs, rows, onRevealInExplorer, projectType, ...handlers } =
    params;
  const copyToClipboard = useCopyToClipboard();
  // 快照分桶键必须是项目根路径（与编辑器域 useLspNavigation / 后端 LSP 会话键同源）；
  // FilesPanel 传入的 projectPath 可能是 worktree 路径，不能直接用作注册表键。
  const projectRootPath =
    useProjectStore((s) => s.projects.find((p) => p.id === projectId)?.path ?? null) ?? projectPath;
  const external = useExternalLibrariesTree({ projectId, projectPath: projectRootPath, dirs });
  // 四个 ref 在同一个 effect 同步（前端架构约定 3），使下方回调保持身份稳定。
  const externalRef = useRef(external);
  const handlersRef = useRef(handlers);
  const revealRef = useRef(onRevealInExplorer);
  const projectTypeRef = useRef(projectType);
  useEffect(() => {
    externalRef.current = external;
    handlersRef.current = handlers;
    revealRef.current = onRevealInExplorer;
    projectTypeRef.current = projectType;
  });

  const onSelectFile = useCallback((filePath: string) => {
    if (externalRef.current.hasExternal(filePath)) {
      const meta = externalRef.current.getMeta(filePath);
      // 「无源码 → 下载源码」提示行：点击是下载动作（IDEA 的 Download Sources）。
      if (meta?.downloadableArchive) {
        void externalRef.current.downloadSources(filePath);
        return;
      }
      void externalRef.current.openFile(filePath);
      return;
    }
    handlersRef.current.onSelectFile(filePath);
  }, []);
  const onSelectNode = useCallback((path: string, isDir: boolean) => {
    if (externalRef.current.hasExternal(path)) {
      externalRef.current.select(path);
      return;
    }
    externalRef.current.clearSelection();
    handlersRef.current.onSelectNode(path, isDir);
  }, []);
  const onToggleDir = useCallback((path: string) => {
    if (externalRef.current.hasExternal(path)) {
      void externalRef.current.toggle(path);
      return;
    }
    void handlersRef.current.onToggleDir(path);
  }, []);
  const onRetryDir = useCallback((path: string) => {
    if (externalRef.current.hasExternal(path)) {
      void externalRef.current.retry(path);
      return;
    }
    void handlersRef.current.onRetryDir(path);
  }, []);
  // 外部节点右键菜单（IDEA 式只读操作集）：主操作 / 复制 / 定位 / 重新加载 / 重新探测。
  // 不出现新建、重命名、删除、移动 —— 库是只读的，那些动作在语义上不存在。
  const [externalMenu, setExternalMenu] = useState<{
    position: { x: number; y: number };
    items: ContextMenuItem[];
  } | null>(null);

  const onContextMenu = useCallback(
    (position: { x: number; y: number }, node: FileNode) => {
      if (!externalRef.current.hasExternal(node.path)) {
        handlersRef.current.onContextMenu(position, node);
        return;
      }
      const tree = externalRef.current;
      const isTopLevel = node.path === EXTERNAL_LIBRARIES_ROOT_ID;
      const items = buildExternalContextMenuItems(
        isTopLevel ? null : (tree.getMeta(node.path) ?? null),
        {
          isLocal: projectTypeRef.current === 'Local',
          copyToClipboard,
          revealInFileManager: revealRef.current,
          openFile: (id) => void tree.openFile(id),
          reload: (id) => void tree.reload(id),
          rescan: (id) => void tree.rescan(id),
          rescanAll: () => void tree.rescanAll(),
        },
      );
      setExternalMenu({ position, items });
    },
    [copyToClipboard],
  );

  const closeExternalMenu = useCallback(() => setExternalMenu(null), []);

  const mergedRows = useMemo(
    () => (external.rows.length ? [...rows, ...external.rows] : rows),
    [rows, external.rows],
  );
  return {
    rows: mergedRows,
    onSelectFile,
    onSelectNode,
    onToggleDir,
    onRetryDir,
    onContextMenu,
    externalMenu,
    closeExternalMenu,
    locate: external.locate,
    selectedPath: external.selectedPath,
  };
}
