import { useCallback, useMemo, useState } from 'react';

import { bumpGitRefresh } from '@/shared/hooks/useGitRefresh';
import { useEditorStore } from '@/shared/store/editorStore';
import { useProjectStore } from '@/shared/store/projectStore';
import {
  activeWorkspaceSession,
  selectActiveCheckoutPath,
  useActiveCheckoutPath,
  useWorkspaceStore,
} from '@/shared/store/workspaceStore';
import type { AgentConfig, AppConfig, Tab } from '@/shared/types';
import { remoteEnvironmentForConnection } from '@/shared/utils/connectionIdentity';
import { WorkspaceSession, type ProjectId } from '@/shared/utils/workspaceRef';

// eslint-disable-next-line import/no-restricted-paths -- shared hook depends on git API for git info refresh
import { getGitInfo } from '../../features/git/api/gitApi';
// eslint-disable-next-line import/no-restricted-paths -- shared hook depends on project API for onboarding check
import { loadOnboardingState } from '../../features/project/api/onboardingApi';
// eslint-disable-next-line import/no-restricted-paths -- shared hook depends on project API for IDE launch
import { openWslIde, openRemoteIde } from '../../features/project/api/projectApi';
// eslint-disable-next-line import/no-restricted-paths -- shared hook depends on terminal for env-blind agent switch
import { switchAgentInTerminal } from '../../features/terminal';
import {
  refreshTerminalForSession,
  // eslint-disable-next-line import/no-restricted-paths -- shared hook depends on terminal addressing for refresh
} from '../../features/terminal/components/terminalCache';
// eslint-disable-next-line import/no-restricted-paths -- shared hook depends on terminal routing for foreground tab
import { foregroundTerminalTab } from '../../features/terminal/components/terminalRouting';

import type { SaveSessionFn } from './useConnectionProjects';

export type ProjectEnvironment = 'wsl' | 'remote';
export interface WslDiffState {
  distro: string;
  projectPath: string;
  filePath: string;
}
interface UseProjectActionsParams {
  environment: ProjectEnvironment;
  config: AppConfig;
  showToast: (message: string, type?: 'info' | 'error') => void;
  saveSession: SaveSessionFn;
}
/**
 * 统一的项目 action hook —— 替代 useWslActions / useRemoteActions。
 *
 * 通过 `environment` 参数分派 WSL 或 Remote 的内部实现。
 * 工作树状态只有一份表示（`workspaceStore.byProject[projectId]`），本 hook 一律经
 * selector / 显式 mutator 读写它 —— 旧的 `activeWorktreePath` / `activeWorktreeBranch`
 * 全局镜像与 `worktreeStateMap` 都已删除（镜像会让跨项目刷新读到别的项目的单元）。
 */
export function useProjectActions({
  environment,
  config,
  showToast,
  saveSession,
}: UseProjectActionsParams) {
  const isWsl = environment === 'wsl';
  // ── Store selectors ──────────────────────────────────────────────────────
  const activeCheckoutPath = useActiveCheckoutPath();
  // ── Diff state (WSL-only) ────────────────────────────────────────────────
  const [wslDiffState, setWslDiffState] = useState<WslDiffState | null>(null);

  // ── Worktree operations（唯一表示：byProject[projectId]）──────────────────

  const openWorktreeTerminal = useCallback(
    (worktreePath: string, branch: string) => {
      // Mirror the local worktree behaviour: on the very first visit to a
      // worktree, show the onboarding guide instead of jumping straight into a
      // terminal.
      void (async () => {
        const pid = useProjectStore.getState().activeProjectId;
        if (!pid) return;
        const onboardingKey = `${pid}::${worktreePath}`;
        const onboardingState = await loadOnboardingState(onboardingKey);
        if (onboardingState === null) return;

        const worktrees = useWorkspaceStore.getState();
        worktrees.setActiveWorkspace(pid, worktreePath, branch);
        worktrees.markWorkspaceOpened(pid, worktreePath, branch);
        if (isWsl) {
          setWslDiffState(null);
        }
      })();
    },
    [isWsl, setWslDiffState],
  );

  const resetTransientState = useCallback(() => {
    const pid = useProjectStore.getState().activeProjectId;
    if (pid) useWorkspaceStore.getState().clearActiveWorkspace(pid);
    if (isWsl) {
      setWslDiffState(null);
    }
  }, [isWsl, setWslDiffState]);

  // ── Git refresh ─────────────────────────────────────────────────────────

  const refreshGit = useMemo(() => {
    const handler = async (_connectionId: string, projectId: ProjectId): Promise<void> => {
      // 单元归属按被刷新的 projectId 取（旧实现读全局镜像 → 跨项目刷新会串到别的工作树）
      const worktreePath = selectActiveCheckoutPath(useWorkspaceStore.getState(), projectId);
      const gitInfo = await getGitInfo(WorkspaceSession.of(projectId, worktreePath)).catch((e) => {
        console.error(`[${isWsl ? 'WSL' : 'SSH'}] Failed to refresh git info:`, e);
        return null;
      });
      if (!gitInfo) return;

      // git_info 的投影只有一份（`projectStore.projects`）—— 曾经的 entries 镜像
      // 是同一事实的第二份副本，删掉后「刷新后卡片不更新」这类漂移不再可能发生。
      useProjectStore.setState((state) => {
        if (!state.activeProject || state.activeProject.id !== projectId) return state;
        return {
          activeProject: { ...state.activeProject, git_info: gitInfo },
          projects: state.projects.map((p) =>
            p.id === projectId ? { ...p, git_info: gitInfo } : p,
          ),
        };
      });
    };
    return handler;
  }, [isWsl]);

  const handleRefreshGit = useCallback(
    async (connectionId: string, projectId: ProjectId) => {
      // 通知 diff 等依赖 Git 状态的缓存失效
      bumpGitRefresh(projectId);
      await refreshGit(connectionId, projectId);
    },
    [refreshGit],
  );
  // ── File selection (WSL-only — Remote uses its own flow) ──────────────

  // 前两个参数（distro / projectPath）已由Workspace地址承载，保留形参以稳定调用签名
  const handleSelectFile = useCallback(
    (_distro: string, _projectPath: string, filePath: string) => {
      const activeProject = useProjectStore.getState().activeProject;
      if (!activeProject) return;

      const projectId = activeProject.id;
      const session = activeWorkspaceSession(projectId);
      const existingTabs = useEditorStore.getState().tabs[session.key];
      const existingDiffTab = existingTabs?.tabs.find(
        (t) => t.data.kind === 'diff' && t.data.filePath === filePath,
      );
      if (existingDiffTab) {
        useEditorStore.getState().activateTab(session.key, existingDiffTab.id);
        return;
      }

      const fileName = filePath.split(/[\\/]/).pop() || filePath;
      const tabId = `tab_${crypto.randomUUID()}`;
      const tab: Tab = {
        id: tabId,
        scope: { kind: 'workspace', session },
        title: fileName,
        data: {
          kind: 'diff',
          filePath,
          fileName,
          diffSource: { workspace: session, revision: { type: 'worktree' } },
        },
      };
      useEditorStore.getState().addTab(tab);
      useEditorStore.getState().activateTab(session.key, tabId);
    },
    [],
  );
  // ── IDE operations ──────────────────────────────────────────────────────

  const handleOpenIde = useCallback(
    (connectionId: string, projectPath: string, ide: string) => {
      if (!ide) {
        showToast('No IDE selected for this project', 'error');
        return;
      }

      if (isWsl) {
        openWslIde(connectionId, projectPath, ide).catch((error) => {
          showToast(String(error), 'error');
        });
      } else {
        // 连接身份 → 建连信息：环境是唯一真相（没有条目镜像可以依赖）。
        const target = remoteEnvironmentForConnection(
          useProjectStore.getState().projects,
          connectionId,
        );
        if (!target) {
          showToast(`Connection ${connectionId} no longer exists`, 'error');
          return;
        }
        openRemoteIde(target.host, target.port, target.username, projectPath, ide).catch(
          (error) => {
            showToast(String(error), 'error');
          },
        );
      }
    },
    [isWsl, showToast],
  );

  const handleOpenWorktreeTerminal = useCallback(
    (_connectionId: string, worktreePath: string, branch: string) => {
      openWorktreeTerminal(worktreePath, branch);
    },
    [openWorktreeTerminal],
  );

  // ── Agent operations ────────────────────────────────────────────────────

  const updateProjectAgent = useCallback(
    (agent: AgentConfig | null) => {
      const activeProject = useProjectStore.getState().activeProject;
      if (!activeProject) return;

      const agentId = agent?.id ?? null;
      const agents = agentId ? [agentId] : [];
      useProjectStore.setState((state) => ({
        projects: state.projects.map((p) =>
          p.id === activeProject.id ? { ...p, selected_agents: agents } : p,
        ),
        activeProject:
          state.activeProject?.id === activeProject.id
            ? { ...state.activeProject, selected_agents: agents }
            : state.activeProject,
      }));
      saveSession().catch(console.error);
    },
    [saveSession],
  );

  const handleSelectAgent = useCallback(
    (agent: AgentConfig | null) => {
      const activeProject = useProjectStore.getState().activeProject;
      if (!activeProject) return;

      const envType = isWsl ? 'Wsl' : 'Remote';
      if (activeProject.environment.type !== envType) return;

      const session = activeWorkspaceSession(activeProject.id);
      // 前台仲裁唯一入口（决议 R1/Q2）；无终端 → 不切换也不刷新（T6：旧写法用 null
      // 吃「Map 插入顺序首个」，会在别的 tab 上静默动 PTY）。
      const target = foregroundTerminalTab(session);

      // 与改造前逐行等形：switch 在 update 之前、refresh 在 update 之后，
      // `updateProjectAgent` 恒只调一次（我一度在这里加了 early-return，
      // 会让 agent 非空但无终端时把它调两遍 —— 已修）。
      if (agent && target) {
        void switchAgentInTerminal(session, target.tab.id, agent.id);
      }
      updateProjectAgent(agent);
      if (!agent && target) {
        setTimeout(() => refreshTerminalForSession(session, target.tab.id), 50);
      }
    },
    [isWsl, config, updateProjectAgent],
  );

  // ── Remote-specific: invokeRemoteGit ────────────────────────────────────

  const invokeRemoteGit = useCallback(
    async (command: string, entryId: string, extra: Record<string, unknown>): Promise<unknown> => {
      if (isWsl) {
        throw new Error('invokeRemoteGit is only available for Remote projects');
      }
      const { invokeRemoteGitCommand } = await import(
        '../../features/connection/api/connectionApi' // eslint-disable-line import/no-restricted-paths
      );
      // 连接身份 → 建连信息：环境是唯一真相（凭据也在环境里，`Unset` 视为缺凭据）。
      const target = remoteEnvironmentForConnection(useProjectStore.getState().projects, entryId);
      if (!target) {
        throw new Error(`No connection for ${entryId}`);
      }
      if (target.auth === 'Unset') {
        throw new Error(`SSH credentials are required for ${entryId}`);
      }
      return invokeRemoteGitCommand(
        command,
        target.host,
        target.port,
        target.username,
        target.auth,
        extra,
      );
    },
    [isWsl],
  );

  // ── Return ───────────────────────────────────────────────────────────────

  return {
    // Worktree state（读：当前激活项目的单元；写：按 projectId 落 byProject，无镜像）
    activeCheckoutPath,
    setActiveWorkspacePath: (path: string | null) => {
      const pid = useProjectStore.getState().activeProjectId;
      if (pid) useWorkspaceStore.getState().setActiveWorkspace(pid, path);
    },

    // Diff state (WSL-only)
    wslDiffState: isWsl ? wslDiffState : undefined,
    setWslDiffState: isWsl ? setWslDiffState : undefined,

    // Worktree operations
    resetTransientState,
    openWorktreeTerminal,

    // Git refresh
    refreshGit,
    handleRefreshGit,

    // File selection (WSL opens diff tab)
    handleSelectFile: isWsl ? handleSelectFile : undefined,

    // IDE
    handleOpenIde,

    // Worktree terminal
    handleOpenWorktreeTerminal,

    // Agent
    handleSelectAgent,
    updateProjectAgent,

    // Remote-specific
    invokeRemoteGit: isWsl ? undefined : invokeRemoteGit,
  };
}
