import { useMemo, useState } from 'react';

import type { DialogState } from '@/shared/components/GitDialog';
import { FolderGitIcon, GitLogoIcon } from '@/shared/components/icons';
import type { Project } from '@/shared/types';
import { localBranchNames } from '@/shared/utils';
import type { ProjectId } from '@/shared/utils/workspaceRef';

import type { ContextMenuItem } from './ContextMenu';

interface UseProjectItemMenuParams {
  project: Project;
  onOpenDialog: (dialog: DialogState) => void;
  onOpenIde?: (projectId: ProjectId) => void;
  onRefresh?: (projectId: ProjectId) => void;
  onOpenSettings?: () => void;
  onRemoveProject: (projectId: ProjectId) => void;
  onCommit?: (projectId: ProjectId) => void;
  onPush?: (projectId: ProjectId) => void;
  onPull?: (projectId: ProjectId) => void;
  hasConfig: boolean;
  /** 打开这个项目的 Tasks（design §4.2c）。`undefined` = 不渲染入口。 */
  onOpenTasks?: (projectId: ProjectId) => void;
}

export function useProjectItemMenu({
  project,
  onOpenDialog,
  onOpenIde,
  onRefresh,
  onOpenSettings,
  onRemoveProject,
  onCommit,
  onPush,
  onPull,
  hasConfig,
  onOpenTasks,
}: UseProjectItemMenuParams) {
  const [gitMenuOpen, setGitMenuOpen] = useState(false);
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number } | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);

  const handleContextMenu = (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setContextMenu({ x: e.clientX, y: e.clientY });
  };

  const closeContextMenu = () => setContextMenu(null);

  const contextMenuItems = useMemo<ContextMenuItem[]>(() => {
    const items: ContextMenuItem[] = [];
    const gitInfo = project.git_info;

    if (project.selected_ide && onOpenIde) {
      items.push({
        label: 'Open in IDE',
        shortcut: 'Ctrl+O',
        action: () => onOpenIde(project.id),
      });
    }

    // 项目级 Tasks 入口：与「Open in IDE」同列（都是「这个项目的下一步」）。
    // 没注入就不渲染 —— 一个点了没反应的菜单项比没有更糟。
    if (onOpenTasks) {
      items.push({
        label: 'Open Tasks',
        action: () => onOpenTasks(project.id),
      });
    }

    if (gitInfo) {
      if (onCommit) {
        items.push({
          label: 'Commit Changes',
          icon: GitLogoIcon,
          action: () => onCommit(project.id),
        });
      }
      if (onPush) {
        items.push({
          label: 'Push',
          icon: GitLogoIcon,
          action: () => onPush(project.id),
        });
      }
      if (onPull) {
        items.push({
          label: 'Pull',
          icon: GitLogoIcon,
          action: () => onPull(project.id),
        });
      }
      items.push({
        label: 'New Branch',
        icon: GitLogoIcon,
        action: () => {
          setGitMenuOpen(false);
          onOpenDialog({
            type: 'new-branch',
            projectId: project.id,
            branches: localBranchNames(gitInfo.branches),
          });
        },
      });
      items.push({
        label: 'New Worktree',
        icon: FolderGitIcon,
        action: () => {
          setGitMenuOpen(false);
          onOpenDialog({
            type: 'new-worktree',
            projectId: project.id,
            branches: localBranchNames(gitInfo.branches),
            projectPath: project.path,
          });
        },
      });
    }

    if (onRefresh) {
      items.push({
        label: 'Refresh Terminal',
        shortcut: 'Ctrl+Alt+R',
        action: () => onRefresh(project.id),
      });
    }

    items.push({ separator: true });

    if (onOpenSettings && hasConfig) {
      items.push({
        label: 'Project Settings',
        action: () => setSettingsOpen(true),
      });
    }

    items.push({
      label: 'Remove Project',
      action: () => onRemoveProject(project.id),
      danger: true,
    });

    return items;
  }, [
    project,
    onOpenDialog,
    onOpenIde,
    onRefresh,
    onOpenSettings,
    onRemoveProject,
    onCommit,
    onPush,
    onPull,
    hasConfig,
    onOpenTasks,
  ]);

  return {
    gitMenuOpen,
    setGitMenuOpen,
    contextMenu,
    handleContextMenu,
    closeContextMenu,
    contextMenuItems,
    settingsOpen,
    setSettingsOpen,
  };
}
