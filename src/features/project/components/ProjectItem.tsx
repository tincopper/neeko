import { useSortable } from '@dnd-kit/sortable';
import React, { useMemo, useState } from 'react';

import { AgentIcon } from '@/features/agent';
import { setProjectAgents } from '@/features/agent/api/agentApi';
import { cn } from '@/lib/utils';
import DeleteConfirmDialog from '@/shared/components/DeleteConfirmDialog';
import type { DialogType } from '@/shared/components/GitDialog';
import { MoreVerticalIcon } from '@/shared/components/icons';
import ProjectGroup from '@/shared/components/ProjectGroup';
import { useProjectStore } from '@/shared/store/projectStore';
import { localBranchNames } from '@/shared/utils';
import { getIdeIconByCommand } from '@/shared/utils/idePresets';
import { sortableCardStyle } from '@/shared/utils/sortableCardStyle';

import { setProjectCollapsed as setProjectCollapsedApi, setProjectIde } from '../api/projectApi';

import ContextMenu from './ContextMenu';
import ProjectGitMenu from './ProjectGitMenu';
import ProjectGitSection from './ProjectGitSection';
import type { ProjectItemProps } from './projectItemTypes';
import ProjectSettingsDialog from './ProjectSettingsDialog';
import { useProjectItemMenu } from './useProjectItemMenu';

interface ProjectItemViewExtras {
  /** 当前项目卡是否处于项目列表的最后一个（决定是否�?hairline�?*/
}

const ProjectItem: React.FC<ProjectItemProps & ProjectItemViewExtras> = ({
  project,
  isActive,
  actions,
  viewConfig,
}) => {
  const {
    onSelectProject,
    onRemoveProject,
    onRefreshGit,
    onOpenDialog,
    onCommit,
    onPush,
    onPull,
    onOpenIde,
    onOpenWorktreeTerminal,
    onOpenSettings,
    onRefresh,
    onShowToast,
    onSaveProjectSettings,
    onOpenTasks,
  } = actions;

  const ideCommandOverrides = viewConfig?.ideCommandOverrides;
  const agents = viewConfig?.agents;
  const config = viewConfig?.config;

  const [projectCollapsed, setProjectCollapsed] = useState(project.collapsed ?? true);

  const [confirmRemove, setConfirmRemove] = useState(false);

  const projects = useProjectStore((s) => s.projects);
  const shortcut = useMemo(() => {
    const idx = projects.findIndex((p) => p.id === project.id);
    if (idx < 0 || idx >= 9) return undefined;
    return `Ctrl+${idx + 1}`;
  }, [projects, project.id]);

  const { listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } =
    useSortable({ id: project.id });

  const {
    gitMenuOpen,
    setGitMenuOpen,
    contextMenu,
    handleContextMenu,
    closeContextMenu,
    contextMenuItems,
    settingsOpen,
    setSettingsOpen,
  } = useProjectItemMenu({
    project,
    onOpenDialog,
    onOpenIde,
    onRefresh,
    onOpenSettings,
    onRemoveProject: () => setConfirmRemove(true),
    onCommit,
    onPush,
    onPull,
    hasConfig: Boolean(config),
    onOpenTasks,
  });

  const toggleCollapsed = async () => {
    const newCollapsed = !projectCollapsed;
    setProjectCollapsed(newCollapsed);
    try {
      await setProjectCollapsedApi(project.id, newCollapsed);
    } catch (e) {
      console.error('Failed to save collapsed state:', e);
    }
  };

  const openDialog = (type: DialogType, e?: React.MouseEvent) => {
    e?.stopPropagation();
    onOpenDialog({
      type,
      projectId: project.id,
      branches: localBranchNames(project.git_info?.branches ?? []),
      ...(type === 'new-worktree' ? { projectPath: project.path } : {}),
    });
  };

  const hasGitActions = !!(onCommit || (project.git_info && (onPush || onPull)));
  const ideIconSrc = project.selected_ide
    ? getIdeIconByCommand(project.selected_ide, ideCommandOverrides)
    : undefined;

  const style = sortableCardStyle({ isDragging, transition, transform });

  return (
    <div
      ref={setNodeRef}
      style={style}
      data-project-id={project.id}
      data-testid="project-card"
      className={cn(
        // H1「唯一高亮」（2026-11-21 定案，废止方案 C 的岛式容器）：所有项目零装饰、
        // 统一 10px 间距；唯一差异 = 当前项目一块表面色底（`--bg-hot`）。岛反过来用——
        // 不是人人都一块底，而是只有当前项目一块，割裂感（11-21 反馈）随之消失。
        // 无描边：真实渲染后用户拍板去掉外围线条（曾用 1px 内描边定义亮色白块边界，
        // 观感噪声 > 收益）。
        //
        // `[--color-bg-hover:var(--bg-hot-hover)]` 是块内 hover 换档：`bg-bg-hover` 编译
        // 产物消费的是 Tailwind @theme 命名空间变量 `--color-bg-hover`（`var(--bg-hover)`
        // 在 **:root 求值后的计算值**继承给子树 —— 覆盖 `--bg-hover` 不会让它重算，实测
        // 无效）。在 hot 块上覆盖 `--color-bg-hover` 本身，子树里既有的
        // `hover:bg-bg-hover` / HoverActionSlot 实底自动切到块内档 —— 亮色主题的全局
        // hover 比海面还深，块内沿用会「悬停时块内反而比块外灰」（机理详见
        // themeVariables.ts surface 组注释）。
        'relative mb-2.5 rounded-lg overflow-visible',
        isActive && 'bg-bg-hot [--color-bg-hover:var(--bg-hot-hover)]',
        isDragging && 'opacity-50 scale-[1.02] shadow-lg shadow-black/20 z-50',
        !isDragging && 'cursor-grab',
      )}
    >
      <ProjectGroup
        name={project.name}
        avatarColor={project.avatar_color}
        expanded={!projectCollapsed}
        ideIconSrc={ideIconSrc}
        forceShowActions={gitMenuOpen}
        dragHandleRef={setActivatorNodeRef}
        dragHandleProps={listeners}
        actions={{
          onToggle: () => void toggleCollapsed(),
          onContextMenu: handleContextMenu,
          onAddWorktree: project.git_info
            ? () =>
                onOpenDialog({
                  type: 'new-worktree',
                  projectId: project.id,
                  branches: localBranchNames(project.git_info?.branches ?? []),
                  projectPath: project.path,
                })
            : undefined,
          onOpenIde: project.selected_ide && onOpenIde ? () => onOpenIde(project.id) : undefined,
          // 项目级 Tasks 入口（design §4.2c）：与右键菜单项是同一个动作。
          onOpenTasks: onOpenTasks ? () => onOpenTasks(project.id) : undefined,
          onRemove: () => setConfirmRemove(true),
        }}
        headerExtra={
          hasGitActions ? (
            <ProjectGitMenu
              project={project}
              open={gitMenuOpen}
              setOpen={setGitMenuOpen}
              trigger={<MoreVerticalIcon size={13} />}
              onCommit={onCommit}
              onPush={onPush}
              onPull={onPull}
              onOpenDialog={openDialog}
            />
          ) : null
        }
      >
        <ProjectGitSection
          project={project}
          isActive={isActive}
          shortcut={shortcut}
          actions={{
            onSelectProject,
            onRefreshGit,
            onOpenWorktreeTerminal,
            onShowToast,
          }}
        />
      </ProjectGroup>

      {contextMenu && (
        <ContextMenu position={contextMenu} onClose={closeContextMenu} items={contextMenuItems} />
      )}

      {settingsOpen && config && (
        <ProjectSettingsDialog
          projectId={project.id}
          projectName={project.name}
          currentAgent={project.selected_agents?.[0] ?? null}
          currentIde={project.selected_ide}
          agents={agents ?? []}
          config={config}
          onClose={() => setSettingsOpen(false)}
          onSave={(agentId, ideCmd) => {
            onSaveProjectSettings?.(project.id, agentId, ideCmd);
            setSettingsOpen(false);
          }}
          renderAgentIcon={(icon, fallback) => (
            <AgentIcon icon={icon} size={16} fallback={fallback} />
          )}
          onSaveAgents={setProjectAgents}
          onSaveIde={setProjectIde}
        />
      )}

      <DeleteConfirmDialog
        pending={confirmRemove ? project : null}
        onCancel={() => setConfirmRemove(false)}
        onConfirm={(p) => onRemoveProject(p.id)}
        title="Remove Project"
        confirmLabel="Remove"
        describe={(p) => (
          <>
            <p className="text-[13px] text-text-primary mb-3 leading-relaxed">
              Are you sure you want to remove <strong className="text-accent-blue">{p.name}</strong>
              ?
            </p>
            <div className="flex flex-col gap-1 p-2 px-3 bg-bg-tertiary rounded-md mb-4 font-mono text-xs">
              <span className="text-text-muted break-all">{p.path}</span>
            </div>
          </>
        )}
      />
    </div>
  );
};

export default React.memo(ProjectItem);
