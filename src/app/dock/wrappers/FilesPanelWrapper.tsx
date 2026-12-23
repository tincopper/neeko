import React, { useCallback } from 'react';

import { openInDefaultBrowser } from '@/features/browser/api/browserApi';
import { useFileActionsContext } from '@/features/editor';
import { FilesPanel, useFileTreeSync, useLocateFileInTree } from '@/features/file';
import type { RenamePathRequest } from '@/features/file';
import {
  createDirectory,
  createNewFile,
  deletePath,
  renamePath,
  revealInFileManager,
} from '@/features/file/api/fileApi';
import { refreshWorkspaceStatus } from '@/features/git/utils/gitStatus';
import { useActiveProject } from '@/features/project';
import { useDebugStore } from '@/features/runner/store/debugStore';
import { useAppContext } from '@/shared/contexts';
import { isViewVisible, panelView } from '@/shared/dock';
import { useEditorStore } from '@/shared/store/editorStore';
import { useProjectStore, selectEntries } from '@/shared/store/projectStore';
import { useUiStateStore } from '@/shared/store/uiStateStore';
import { activeWorkspaceSession, useActiveWorkspaceKey } from '@/shared/store/workspaceStore';
import { selectZoneRuntime } from '@/shared/ui-scope';
import { filePathToFileUrl, openHtmlInBrowserPanel } from '@/shared/utils/browserUtils';
import { canonicalFsPath } from '@/shared/utils/fileRef';
import { findFileTabByPath } from '@/shared/utils/fileTabIdentity';

/** 视图身份（ViewKey 只允许由 `shared/dock/viewKey` 铸造，模块级以便 selector 引用稳定）。 */
const FILES_VIEW = panelView('files');

/**
 * Files dock 面板适配层：读取 file context + store 并透传给 FilesPanel。
 * 目录加载/刷新/展开/事件刷新编排由 useFileTreeSync 承担（feature hook），
 * 本层只做 dock 适配（isActive）与文件 CRUD / 浏览器打开等展示侧动作。
 */
const FilesPanelWrapper: React.FC = React.memo(() => {
  const { onFileSelect } = useFileActionsContext();
  const { project, worktreePath } = useActiveProject();
  const { config, showToast } = useAppContext();
  const projectName = project?.name ?? null;
  const fileRootPath = worktreePath ?? project?.path ?? null;
  const activeProjectId = useProjectStore((s) => s.activeProjectId);
  const activeWorkspaceKey = useActiveWorkspaceKey(project?.id ?? null);
  const projectPath = fileRootPath;
  // 变更条目按 Workspace 取（worktree 视图渲染的是该单元工作树，主仓条目会误着色）；
  // 同一 Workspace 键也是 tab 空间键，着色 / 定位 / 改名迁移共用。
  const workspaceKey = project ? activeWorkspaceKey : null;
  const changedFiles = useProjectStore((s) =>
    workspaceKey ? selectEntries(s, workspaceKey) : undefined,
  );
  const { canLocateFile, target: locateTarget } = useLocateFileInTree(workspaceKey, fileRootPath);
  // 工作区高亮只认工作区目标；外部目标由外部树自己盖 active。
  const workspaceActivePath = locateTarget?.kind === 'workspace' ? locateTarget.path : null;

  // 面板在 dock 中激活（任一 zone 激活且展开）才发起首次加载
  const isActive = useUiStateStore((s) =>
    isViewVisible(selectZoneRuntime(s, activeProjectId), FILES_VIEW),
  );

  // 目录加载 / file-tree-changed 事件刷新 / 手动刷新 / 懒加载展开（feature hook）
  // treeProjectId 同时是本面板的项目身份（拖拽 / CRUD 寻址）与树的寻求地址 ——
  // 「Local 取 activeProjectId、其余取 project.id」只在这里派生一次。
  const { handleRefresh, refreshing, treeOwner, treeProjectId, makeDirLoader } = useFileTreeSync({
    project,
    activeProjectId,
    fileRootPath,
    isActive,
  });

  // 在 Browser Panel 中打开 HTML 文件（仅本地项目）
  // filePath 是相对于项目根的路径，需要拼接为绝对路径
  const handleOpenInBrowser = useCallback(
    (filePath: string) => {
      if (project?.type === 'Local' && projectPath) {
        openHtmlInBrowserPanel(canonicalFsPath(projectPath, filePath));
      }
    },
    [project?.type, projectPath],
  );

  // 用系统默认浏览器打开 HTML 文件
  const handleOpenInSystemBrowser = useCallback(
    (filePath: string) => {
      if (project?.type === 'Local' && projectPath) {
        const absPath = canonicalFsPath(projectPath, filePath);
        const fileUrl = filePathToFileUrl(absPath);
        openInDefaultBrowser(fileUrl, project.id).catch((err) => {
          console.error('[FilesPanelWrapper] Failed to open in system browser:', err);
          showToast('Failed to open in system browser', 'error');
        });
      }
    },
    [project, projectPath, showToast],
  );

  // 在系统文件管理器中显示文件（确保传绝对路径）
  const handleRevealInExplorer = useCallback(
    (filePath: string) => {
      const absPath = projectPath ? canonicalFsPath(projectPath, filePath) : filePath;
      revealInFileManager(absPath).catch((err) => {
        console.error('[FilesPanelWrapper] Failed to reveal in file manager:', err);
      });
    },
    [projectPath],
  );

  // 新建文件/目录/删除：统一走 file 域命令，root 使用 worktree 或项目根
  // 错误向上抛给 FilesPanel 处理（弹通知），成功后静默刷新目录树
  const handleCreate = useCallback(
    async (dirPath: string, name: string, kind: 'file' | 'dir') => {
      if (!treeProjectId) return;
      const relPath = dirPath ? `${dirPath}/${name}` : name;
      if (kind === 'file') {
        await createNewFile(activeWorkspaceSession(treeProjectId), relPath);
      } else {
        await createDirectory(activeWorkspaceSession(treeProjectId), relPath);
      }
      handleRefresh();
      // 显式刷新**该单元**的 status，使新文件立即着色（Untracked）
      if (workspaceKey) void refreshWorkspaceStatus(workspaceKey);
      // 新建文件成功后自动在编辑器打开（相对根路径，与点击树行同一条入口）。
      // 打开失败不回滚创建结果，也不把「文件已建好」报成 New File 失败 —— 只记日志。
      if (kind === 'file') {
        void onFileSelect(relPath).catch((err) => {
          console.error('[FilesPanelWrapper] Failed to open created file:', err);
        });
      }
    },
    [treeProjectId, handleRefresh, workspaceKey, onFileSelect],
  );

  const handleCreateFile = useCallback(
    (dirPath: string, name: string) => handleCreate(dirPath, name, 'file'),
    [handleCreate],
  );

  const handleCreateDirectory = useCallback(
    (dirPath: string, name: string) => handleCreate(dirPath, name, 'dir'),
    [handleCreate],
  );

  const handleDeletePath = useCallback(
    async (path: string) => {
      if (!treeProjectId) return;
      await deletePath(activeWorkspaceSession(treeProjectId), path);
      handleRefresh();
      if (workspaceKey) void refreshWorkspaceStatus(workspaceKey);
    },
    [treeProjectId, handleRefresh, workspaceKey],
  );

  const handleRenamePath = useCallback(
    async (request: RenamePathRequest) => {
      if (!treeProjectId) return;
      const { path, newName, isDir } = request;

      // 目标地址（同目录内改名）只服务前端**身份预检**，不参与后端语义：后端以文件系统
      // 事实判定「目标存在即冲突」（VS Code 语义，不覆盖）。
      const parent = path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '';
      const targetPath = parent ? `${parent}/${newName}` : newName;

      // ① 身份预检（防御性，不是另一套用户语义）：目标 FileRef 已作为 tab 打开时，迁移会
      //    造出「同一文件两条 tab」。判定只走 `findFileTabByPath`（红线 12），不比字符串。
      //    目录改名的目标是一个目录，不可能是 file tab 地址；其后代冲突由 store 的
      //    FileRef 预检在写入前整体拒绝（不产生半迁移）。
      if (!isDir && workspaceKey && fileRootPath) {
        const openTabs = useEditorStore.getState().tabs[workspaceKey]?.tabs ?? [];
        if (findFileTabByPath(openTabs, fileRootPath, targetPath)) {
          throw new Error(`"${newName}" is already open in the editor. Choose a different name.`);
        }
      }

      // ② 后端：文件系统改名 + DAP 断点路径迁移（一次 IPC）。失败（目标存在 = Conflict、
      //    源不存在 = NotFound）时后端什么都没改 —— 下面两步一律不执行。
      const result = await renamePath(activeWorkspaceSession(treeProjectId), path, newName);

      // ③ 文件**资源地址**迁移（唯一原语）：只改 filePath / fileName / title。
      //    tab 实例 id 与布局引用不动 —— 它们才是 React key、视图快照与回写登记的键，
      //    改 id 会卸载重建非受控编辑器（丢未保存文本 / 选区 / 滚动）。
      //    迁移范围取后端回报的 `was_dir`（文件系统事实），而不是前端猜的类型。
      if (workspaceKey && fileRootPath) {
        const migration = useEditorStore.getState().migrateFileTabPaths(workspaceKey, {
          root: fileRootPath,
          oldPath: result.old_path,
          newPath: result.new_path,
          recursive: result.was_dir,
        });
        // `no-space` = 该 Workspace 没有 tab 空间，也就是**没有已打开的文件需要更新** ——
        // 这是改名最常见的成功路径（用户根本没打开这个文件），不是失败。
        // 曾把「非 ok」一律当错误抛出，于是每次改未打开的文件都弹
        // 「the editor tabs could not be updated. Reopen it.」的假失败（2026-12-14 实测）。
        if (!migration.ok && migration.reason === 'conflict') {
          // 真冲突（磁盘已改名，但新地址已被另一条 tab 占用）不能静默：
          // 那条 tab 仍指向不存在的旧路径，必须让用户知道要重开。
          throw new Error(
            `Renamed to "${newName}", but that file is already open in the editor. Reopen it.`,
          );
        }
      }

      // ④ 断点 projection 重新读取：debug store 是断点快照的**唯一**写入口，
      //    不在此手写 breakpoint map（否则就是第二份迁移逻辑）。
      await useDebugStore.getState().loadBreakpoints(treeProjectId);

      handleRefresh();
      if (workspaceKey) void refreshWorkspaceStatus(workspaceKey);
    },
    [treeProjectId, workspaceKey, fileRootPath, handleRefresh],
  );

  return (
    <FilesPanel
      projectName={projectName}
      projectPath={projectPath}
      projectId={treeProjectId}
      activeFilePath={workspaceActivePath}
      onSelectFile={onFileSelect}
      onRefresh={handleRefresh}
      refreshing={refreshing}
      owner={treeOwner}
      makeDirLoader={makeDirLoader}
      projectType={project?.type ?? null}
      onOpenInBrowser={handleOpenInBrowser}
      onOpenInSystemBrowser={handleOpenInSystemBrowser}
      onRevealInExplorer={handleRevealInExplorer}
      onCreateFile={handleCreateFile}
      onCreateDirectory={handleCreateDirectory}
      onDeletePath={handleDeletePath}
      onRenamePath={handleRenamePath}
      changedFiles={changedFiles}
      locateTarget={locateTarget}
      canLocateFile={canLocateFile}
      autoLocateFileOnTabSwitch={config.autoLocateFileOnTabSwitch}
    />
  );
});
FilesPanelWrapper.displayName = 'FilesPanelWrapper';

export default FilesPanelWrapper;
export { FilesPanelWrapper };
