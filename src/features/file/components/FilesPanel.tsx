import React, { useCallback, useEffect, useMemo, useRef } from 'react';

import DeleteConfirmDialog from '@/shared/components/DeleteConfirmDialog';
import type { DirTreeResult, FileChange } from '@/shared/types';
import { buildFileTreeView, flattenFileTreeView } from '@/shared/utils/fileTree';
import type { ProjectId } from '@/shared/utils/workspaceRef';

import { useFilePanelState } from '../hooks/useFilePanelState';
import { useFilesPanelExternalTree } from '../hooks/useFilesPanelExternalTree';
import { useGitDecorationProjection } from '../hooks/useGitDecorationProjection';
import { usePanelDeselect } from '../hooks/usePanelDeselect';
import { useFileStore } from '../store';
import type { RenamePathRequest } from '../types';
import { displayHomePath } from '../utils/fileTreeUtils';
import { compactJavaPackages } from '../utils/javaPackageTree';

import FilesPanelContextMenus from './FilesPanelContextMenus';
import FilesPanelHeader from './FilesPanelHeader';
import FileTreeList from './FileTreeList';
import InlineNameInput from './InlineNameInput';

export { displayHomePath };

interface FilesPanelProps {
  projectName: string | null;
  projectPath?: string | null;
  /** 项目 ID — 用于拖拽文件时传给 sendToAgent */
  projectId: ProjectId | null;
  activeFilePath: string | null;
  onSelectFile: (filePath: string) => void;
  onRefresh: () => void;
  refreshing: boolean;
  /**
   * 数据归属 `${projectId}:${rootPath}`（[`fileTreeOwner`] 铸造）。
   * 展开态与目录缓存同存于此坐标系，切项目/worktree 时一起作废。
   */
  owner: string | null;
  /** 目录加载器（store.loadDir 的 loader 入参）：读取深度等语义由上层决定 */
  makeDirLoader: (dirPath: string) => () => Promise<DirTreeResult>;
  /** 项目类型 */
  projectType?: 'Local' | 'Wsl' | 'Remote' | null;
  /** 在 Browser Dock Panel 中打开 HTML 文件 */
  onOpenInBrowser?: (filePath: string) => void;
  /** 用系统默认浏览器打开 HTML 文件 */
  onOpenInSystemBrowser?: (filePath: string) => void;
  /** 在系统文件管理器中显示 */
  onRevealInExplorer?: (filePath: string) => void;
  /** git 变更文件列表（装饰投影输入：着色 + 目录聚合徽标） */
  changedFiles?: FileChange[];
  /** 新建文件（dirPath 为相对根的目录，'' 表示根目录） */
  onCreateFile?: (dirPath: string, name: string) => Promise<void> | void;
  /** 新建目录 */
  onCreateDirectory?: (dirPath: string, name: string) => Promise<void> | void;
  /** 删除文件或目录 */
  onDeletePath?: (path: string, isDir: boolean) => Promise<void> | void;
  /** 重命名文件或目录（同目录内改名） */
  onRenamePath?: (request: RenamePathRequest) => Promise<void> | void;
  /** 定位目标：当前激活 file tab 的路径（null 表示无 file tab） */
  locateTargetPath?: string | null;
  /** 当前是否有 file tab 打开（无则按钮置灰） */
  canLocateFile?: boolean;
  /** 切换 file tab 时是否自动定位（默认开启；关闭后仅按钮可手动定位） */
  autoLocateFileOnTabSwitch?: boolean;
}

function FilesPanel({
  projectName,
  projectPath,
  projectId,
  activeFilePath,
  onSelectFile,
  onRefresh,
  refreshing,
  owner,
  makeDirLoader,
  projectType,
  onOpenInBrowser,
  onOpenInSystemBrowser,
  onRevealInExplorer,
  onCreateFile,
  onCreateDirectory,
  onDeletePath,
  onRenamePath,
  changedFiles,
  locateTargetPath,
  canLocateFile,
  autoLocateFileOnTabSwitch = true,
}: FilesPanelProps) {
  const dirs = useFileStore((s) => s.dirs);
  const loadStates = useFileStore((s) => s.loadStates);
  const truncatedDirs = useFileStore((s) => s.truncatedDirs);
  // dirs 镜像 ref：readDir 用稳定闭包读取（身份不随 dirs 变化抖动——
  // 否则 handleToggleDir 每次渲染重建，FileTreeRow memo 比较器按回调身份
  // 比较会令整树重渲染，击穿 S4 render-count 兜底）。
  const dirsRef = useRef(dirs);
  useEffect(() => {
    dirsRef.current = dirs;
  }, [dirs]);
  // 稳定闭包：readDir 身份不变 → handleToggleDir 身份不变 → 行 memo 生效。
  const readDirCb = useCallback((dirPath: string) => dirsRef.current[dirPath] ?? [], []);
  const state = useFilePanelState({
    projectPath,
    owner,
    onSelectFile,
    onRefresh,
    makeDirLoader,
    readDir: readDirCb,
    projectType,
    onOpenInBrowser,
    onOpenInSystemBrowser,
    onRevealInExplorer,
    onCreateFile,
    onCreateDirectory,
    onDeletePath,
    onRenamePath,
  });

  const decorate = useGitDecorationProjection(changedFiles);

  // 视图树：组装期 join（git 投影 + 逐节点视图状态统一盖章）。
  // 已展开目录内容来自各自缓存，根刷新不影响子树。
  const viewTree = useMemo(
    () =>
      buildFileTreeView(
        dirs,
        state.expandedDirs,
        {
          activeFilePath,
          selectedPath: state.selectedNode?.path ?? null,
          dirLoadStates: loadStates,
          truncatedDirs,
          creating: state.creating,
          creatingValue: state.creatingValue,
          renaming: state.renaming,
        },
        decorate,
      ),
    [
      dirs,
      state.expandedDirs,
      activeFilePath,
      loadStates,
      truncatedDirs,
      state.selectedNode,
      state.creating,
      state.creatingValue,
      state.renaming,
      decorate,
    ],
  );

  // 包视图（Java 单子目录链压行）：视图树 → 压行 → 扁平行。
  const packageView = useMemo(() => compactJavaPackages(viewTree), [viewTree]);

  // S4：视图树 → 扁平行（按渲染顺序），交 FileTreeList 窗口化渲染（O(可见行数)）。
  // 定位滚动（scrollToIndex）由 FileTreeList 收口。
  const rows = useMemo(() => flattenFileTreeView(packageView), [packageView]);
  const externalTree = useFilesPanelExternalTree({
    projectId,
    projectPath: projectPath ?? null,
    dirs,
    rows,
    onSelectFile,
    onSelectNode: state.handleSelectNode,
    onToggleDir: state.handleToggleDir,
    onRetryDir: state.expandDir,
    onContextMenu: state.handleContextMenu,
    onRevealInExplorer,
    projectType,
  });
  const selectedPath = state.selectedNode?.path ?? null;
  // 首次加载（根无内容且 loading）显示 Loading；失败且无内容显示重试
  const isLoading = loadStates[''] === 'loading' && !dirs[''];
  const loadFailed = loadStates[''] === 'error' && !dirs[''];

  // 定位：复用「点击选中」同一流程（selectedNode → isSelected 高亮 + 展开父目录）。
  // 与手动点击文件的选中/滚动完全一致，不单独维护一套高亮。
  // locateSignal：显式定位信号，透传给 FileTreeList 驱动「目标已选中」的重复定位滚动。
  const { locateFile, locateSignal } = state;
  const handleLocateFile = useCallback(() => {
    if (locateTargetPath) {
      void locateFile(locateTargetPath);
    }
  }, [locateTargetPath, locateFile]);
  // 切换 file tab（locateTargetPath 变化）时自动定位 —— 与点击定位按钮走同一
  // 选中流程。用 ref 记住上一次目标，避免每次渲染重复定位。
  // 关闭 autoLocateFileOnTabSwitch 后不做自动定位（按钮仍可手动定位）。
  const prevLocateTargetRef = useRef<string | null | undefined>(null);
  useEffect(() => {
    if (
      autoLocateFileOnTabSwitch &&
      locateTargetPath &&
      locateTargetPath !== prevLocateTargetRef.current
    ) {
      void locateFile(locateTargetPath);
    }
    prevLocateTargetRef.current = locateTargetPath;
  }, [autoLocateFileOnTabSwitch, locateTargetPath, locateFile]);
  // 面板空白选根 + 面板外点击全局取消选中（数据流收口见 usePanelDeselect）
  const { panelRef, handlePanelBackgroundClick } = usePanelDeselect({
    handleSelectNode: state.handleSelectNode,
    clearSelection: state.clearSelection,
  });

  if (!projectName) {
    return (
      <div className="flex-1 flex items-center justify-center p-4">
        <p className="text-[var(--font-size)] text-text-secondary text-center">
          Select a project to browse files
        </p>
      </div>
    );
  }

  return (
    <div
      ref={panelRef}
      className="flex flex-col h-full"
      role="presentation"
      onClick={handlePanelBackgroundClick}
    >
      <FilesPanelHeader
        projectName={projectName}
        projectPath={projectPath}
        displayPath={state.displayPath}
        onCreateFile={
          onCreateFile ? () => state.startCreating(state.getCreationDir(), 'file') : undefined
        }
        onCreateDirectory={
          onCreateDirectory ? () => state.startCreating(state.getCreationDir(), 'dir') : undefined
        }
        onCollapseAll={state.collapseAll}
        canCollapse={state.canCollapse}
        onRefresh={state.handleRefresh}
        refreshing={refreshing}
        onLocateFile={handleLocateFile}
        canLocateFile={canLocateFile}
      />

      {/* 新建输入行放在树列表第一个位置（根目录级，位于滚动区外） */}
      {state.creating && state.creating.dirPath === '' && (
        <InlineNameInput
          kind={state.creating.kind}
          value={state.creatingValue}
          onChange={state.setCreatingValue}
          onSubmit={state.submitCreating}
          onCancel={state.cancelCreating}
          indent={4}
        />
      )}
      {/* 树列表：loading / error / empty 三态 + 虚拟化渲染 + 定位滚动（FileTreeList 收口） */}
      <FileTreeList
        rows={externalTree.rows}
        selectedPath={selectedPath}
        locateSignal={locateSignal}
        isLoading={isLoading}
        loadFailed={loadFailed}
        projectId={projectId}
        onSelectFile={externalTree.onSelectFile}
        onToggleDir={externalTree.onToggleDir}
        onRetryDir={externalTree.onRetryDir}
        onRefresh={onRefresh}
        onContextMenu={externalTree.onContextMenu}
        onSelectNode={externalTree.onSelectNode}
        onSelectRoot={() => state.handleSelectNode('', true)}
        onCreatingValueChange={state.setCreatingValue}
        onCreatingSubmit={state.submitCreating}
        onCreatingCancel={state.cancelCreating}
        onRenamingChange={state.handleRenamingChange}
        onRenamingSubmit={state.submitRenaming}
        onRenamingCancel={state.cancelRenaming}
      />

      {/* 两套右键菜单：工作区节点 / 外部库节点（语义不同，见组件注释） */}
      <FilesPanelContextMenus
        workspaceNode={state.contextMenu}
        buildWorkspaceItems={state.buildContextMenuItems}
        onCloseWorkspace={state.closeContextMenu}
        external={externalTree.externalMenu}
        onCloseExternal={externalTree.closeExternalMenu}
      />

      <DeleteConfirmDialog
        pending={state.confirmDelete}
        onCancel={state.closeDeleteConfirm}
        onConfirm={(item) => {
          state.closeDeleteConfirm();
          void state.handleDelete(item.path, item.isDir);
        }}
        title={(item) => `Delete ${item.isDir ? 'Folder' : 'File'}`}
        describe={(item) => (
          <>Are you sure you want to delete &quot;{item.path}&quot;? This cannot be undone.</>
        )}
      />
    </div>
  );
}

export default React.memo(FilesPanel);
