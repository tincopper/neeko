import React, { useCallback, useMemo } from 'react';

import { PullRequestsPanel } from '@/features/git';
import { useActiveProject } from '@/features/project';
import { useAppContext } from '@/shared/contexts';
import { isViewVisible, panelView } from '@/shared/dock';
import { useEditorStore } from '@/shared/store/editorStore';
import { useProjectStore } from '@/shared/store/projectStore';
import { useUiStateStore } from '@/shared/store/uiStateStore';
import { activeWorkspaceSession } from '@/shared/store/workspaceStore';
import type { Tab } from '@/shared/types';
import { selectZoneRuntime } from '@/shared/ui-scope';
import { ProjectId, WorkspaceSession } from '@/shared/utils/workspaceRef';

/** 视图身份（ViewKey 只允许由 `shared/dock/viewKey` 铸造，模块级以便 selector 引用稳定）。 */
const PULL_REQUESTS_VIEW = panelView('pullRequests');

/**
 * Pull Requests dock 面板适配层：仅本地项目渲染（canManagePRs capability）。
 * 面板不可见时不渲染面板本身（省 gh CLI 调用）。
 */
const PullRequestsPanelWrapper: React.FC = React.memo(() => {
  const { showToast } = useAppContext();
  const { project, commands, capabilities, worktreePath } = useActiveProject();

  // Only load PR data when the panel is active — avoids gh CLI call on project switch.
  const activeProjectId = useProjectStore((s) => s.activeProjectId);
  const isActive = useUiStateStore((s) =>
    isViewVisible(selectZoneRuntime(s, activeProjectId), PULL_REQUESTS_VIEW),
  );

  const tabKey = useMemo(() => {
    if (!project) return '';
    // worktree tab key 仅对 local 项目生效（WSL/Remote 使用各自的 worktree 流程）
    if (project.type === 'Local') {
      return WorkspaceSession.of(project.id, worktreePath ?? null).key;
    }
    return project.id;
  }, [project, worktreePath]);

  const onRefreshGit = useCallback(
    async (_projectId: ProjectId) => {
      void _projectId;
      if (!project || !commands) return;
      const gitInfo = await commands.refreshGitInfo();
      // `null` = 这个目录不是 git 仓库（合法答案）⇒ 没有分支 / 工作树可合并。
      if (!gitInfo) return;
      // 只合并 per-project 字段（分支清单 / 工作树清单 / provider）。
      // current_branch 的唯一写者是 applyStatus（主仓单元投影）—— 旧实现靠
      // 「worktree 激活时保留主分支名」的特例，是共享单槽造出来的补丁。
      useProjectStore.setState((state) => {
        const nextProjects = state.projects.map((p) =>
          p.id === project.id && p.git_info
            ? {
                ...p,
                git_info: {
                  ...p.git_info,
                  branches: gitInfo.branches,
                  worktrees: gitInfo.worktrees,
                  git_provider: gitInfo.git_provider,
                },
              }
            : p,
        );
        return {
          projects: nextProjects,
          activeProject:
            state.activeProjectId === project.id
              ? (nextProjects.find((p) => p.id === project.id) ?? state.activeProject)
              : state.activeProject,
        };
      });
    },
    [project, commands],
  );

  const handleOpenTerminal = useCallback(
    (command: string, title: string) => {
      if (!project) return;
      const editorState = useEditorStore.getState();
      const tabId = crypto.randomUUID();
      const tab: Tab = {
        id: tabId,
        // tab 身份直接持真实 project id 的 session（值在手边：上面已守卫 project 非空），
        // 不能用复合 worktree tab key，也不从 tabKey 反解
        scope: { kind: 'workspace', session: activeWorkspaceSession(project.id) },
        title,
        data: {
          kind: 'terminal',
          agentId: null,
          taskCommand: command,
        },
      };
      editorState.addTab(tab);
      editorState.activateTab(tabKey, tabId);
    },
    [project, tabKey],
  );

  if (!project) {
    return (
      <div className="flex h-full items-center justify-center p-4 text-xs text-muted-foreground">
        No project selected
      </div>
    );
  }

  if (!capabilities?.canManagePRs) {
    return null;
  }

  // Don't render PullRequestsPanel until user clicks the tab — saves a gh CLI call.
  if (!isActive) {
    return <div className="h-full w-full" />;
  }

  return (
    <PullRequestsPanel
      projectId={project.id}
      tabKey={tabKey}
      onShowToast={showToast}
      onRefreshGit={onRefreshGit}
      onOpenTerminal={handleOpenTerminal}
    />
  );
});
PullRequestsPanelWrapper.displayName = 'PullRequestsPanelWrapper';

export default PullRequestsPanelWrapper;
export { PullRequestsPanelWrapper };
