import { useState, useEffect } from 'react';

import { useProjectStore, selectHasStatus } from '@/shared/store/projectStore';
import { useWorkspaceStore } from '@/shared/store/workspaceStore';
import type { GitBranchRef, Worktree } from '@/shared/types';
import { reportFrontendError } from '@/shared/utils/errorReporting';
import { ProjectId, WorkspaceSession } from '@/shared/utils/workspaceRef';

/* eslint-disable import/no-restricted-paths -- session bootstrap needs git API for reading git info */
import { canonicalWorktreePath, getGitBranchInfo, getWorkspaceStatus } from '../../git/api/gitApi';
import { useGitPerfSuggestion } from '../../git/hooks/useGitPerfSuggestion';
import { useGitStatusEventsSync } from '../../git/hooks/useGitStatusEventsSync';
/* eslint-enable import/no-restricted-paths */
// eslint-disable-next-line import/no-restricted-paths -- session bootstrap needs project API for listing projects
import { listProjects } from '../../project/api/projectApi';
import { loadSession } from '../api/sessionApi';

/**
 * 初始化硬超时：任何 bootstrap 环节挂起（IPC 卡死、promise 永不 settle）时，
 * 超时强制退出 splash——应用骨架可用性优先于完整恢复。
 */
const BOOTSTRAP_HARD_TIMEOUT_MS = 10_000;

export function useSessionBootstrap(deps: {
  loadProjects: () => Promise<void>;
  restoreWorktreeState: (worktreeState: Record<string, string>) => void;
}) {
  const [initialSidebarWidth, setInitialSidebarWidth] = useState<number>(280);
  const [initializing, setInitializing] = useState(true);

  const { loadProjects, restoreWorktreeState } = deps;

  // git 状态事件流同步（git-changed 兜底刷新 + git-status-snapshot 版本化快照），
  // 监听注册与去抖调度在 useGitStatusEventsSync 内部自管理
  useGitStatusEventsSync();
  useGitPerfSuggestion();

  useEffect(() => {
    let active = true;
    const finishInitializing = () => {
      if (active) setInitializing(false);
    };

    // 超时兜底：无论初始化链路结局如何，splash 必须退出
    const hardTimeout = setTimeout(finishInitializing, BOOTSTRAP_HARD_TIMEOUT_MS);

    // `loadProjects` 与 `loadSession` 是两个并发 IPC。激活项目的恢复要读
    // `state.projects`（判断那个 id 还在不在），所以必须先把项目列表等回来 ——
    // 否则 loadSession 先落地时会被当成「项目已删」而**静默丢弃**激活态
    // （用户看到的就是「重启后又要重新点一次项目」）。
    const projectsReady = loadProjects();

    projectsReady.then(async () => {
      try {
        const projects = await listProjects();
        if (!active) return;
        const defaultGitInfo = {
          current_branch: '',
          branches: [] as GitBranchRef[],
          worktrees: [] as Worktree[],
          git_provider: '',
        };

        const patchGitInfo = (projectId: ProjectId, patch: Partial<typeof defaultGitInfo>) => {
          useProjectStore.setState((state) => {
            const nextProjects = state.projects.map((proj) => {
              if (proj.id !== projectId) return proj;
              return { ...proj, git_info: { ...(proj.git_info ?? defaultGitInfo), ...patch } };
            });
            return {
              projects: nextProjects,
              activeProject:
                state.activeProjectId === projectId
                  ? (nextProjects.find((proj) => proj.id === projectId) ?? state.activeProject)
                  : state.activeProject,
            };
          });
        };

        for (const p of projects) {
          // 非 git 项目（git_info 为 null）跳过所有 git 命令
          if (p.git_info === null) continue;
          const mainKey = WorkspaceSession.of(p.id, null).key;
          // 主仓单元 status：走同一写入口（applyStatus 内含 version gate），侧栏
          // 激活单元由 useVisibleWorkspaces 声明给后端（挂载 + 释放由后端 reconcile）。
          if (!selectHasStatus(useProjectStore.getState(), mainKey)) {
            getWorkspaceStatus(WorkspaceSession.of(p.id, null))
              .then((snapshot) => {
                if (!active || snapshot.workspace_key !== mainKey) return;
                useProjectStore.getState().applyStatus(snapshot);
              })
              .catch((err) => {
                if (active) reportFrontendError('session.gitStatus', err);
              });
          }

          getGitBranchInfo(WorkspaceSession.of(p.id, null))
            .then((branchInfo) => {
              if (!active) return;
              // 只写 per-project 元数据；current_branch 的唯一写者是 applyStatus
              // （主仓单元投影），bootstrap 不再各自覆盖它。
              patchGitInfo(p.id, {
                branches: branchInfo.branches,
                worktrees: branchInfo.worktrees,
              });
            })
            .catch((err) => {
              if (active) reportFrontendError('session.gitBranchInfo', err);
            });
        }
      } catch {
        // Ignore — best-effort branch metadata fetch
      }
    });

    loadSession()
      .then(async (session) => {
        // 等项目列表落地后再读 `state.projects`（见上面 projectsReady 的说明）。
        // 失败也无所谓：`loadProjects` 内部已吞掉错误并 resolve。
        await projectsReady;
        if (!active) return;
        if (session.sidebar_width) {
          setInitialSidebarWidth(session.sidebar_width);
        }
        const wtState = session.worktree_state;
        if (wtState && typeof wtState === 'object') {
          restoreWorktreeState(wtState);
        }

        // 恢复上次活动的项目（来自 session 持久化的 active_project_id）
        const activeId = session.active_project_id as ProjectId;
        if (activeId) {
          const state = useProjectStore.getState();
          const activeProj = state.projects.find((p) => p.id === activeId) ?? null;
          if (activeProj) {
            // 激活项目与「是不是 git 项目」无关：先落下单一表示，再决定要不要拉 git。
            // 旧实现把 `git_info === null` 的早退放在这之前，于是**非 git 项目永远
            // 恢复不了激活态**（表现为「重启后又要重新点一次项目」）。
            useProjectStore.setState({
              activeProjectId: activeId,
              activeProject: activeProj,
            });

            // 非 git 项目没有分支 / worktree 可恢复，跳过所有 git 命令。
            if (activeProj.git_info === null) {
              finishInitializing();
              return;
            }

            // 触发 git info 刷新，确保 commit panel 立即展示数据
            const defaultGitInfo = {
              current_branch: '',
              branches: [] as GitBranchRef[],
              worktrees: [] as Worktree[],
              git_provider: '',
            };
            const patchGitInfo = (patch: Partial<typeof defaultGitInfo>) => {
              useProjectStore.setState((s) => {
                const nextProjects = s.projects.map((p) =>
                  p.id === activeId
                    ? { ...p, git_info: { ...(p.git_info ?? defaultGitInfo), ...patch } }
                    : p,
                );
                return {
                  projects: nextProjects,
                  activeProject:
                    s.activeProjectId === activeId
                      ? (nextProjects.find((p) => p.id === activeId) ?? s.activeProject)
                      : s.activeProject,
                };
              });
            };
            // 不在这里拉 status：激活哪个单元由下面的恢复流程决定，
            // 统一由 useVisibleWorkspaces 声明（避免旧实现里
            // 「先按主仓拉一次、随后才恢复 worktree」导致首屏显示主仓内容）。
            getGitBranchInfo(WorkspaceSession.of(activeId, null))
              .then(async (branchInfo) => {
                if (!active) return;
                patchGitInfo({
                  branches: branchInfo.branches,
                  worktrees: branchInfo.worktrees,
                });
                // 恢复上次激活的 worktree（session 只持久化了 path）：
                // worktrees 此刻已加载，清单就是**权威**（后端 `git worktree list` 的结果）。
                // 恢复上次激活的单元：只写单一表示 byProject[projectId]
                // （旧实现同时写三份镜像字段，读镜像的事件回调因此会拿到别的单元的路径）
                const restoredWtPath = wtState?.[activeId];
                if (restoredWtPath) {
                  const store = useWorkspaceStore.getState();
                  // 清单路径已由后端归一出 canonical（见 backend/git-domain §12），
                  // 但 session 文件里存的是**上一次写入**的路径，历史版本可能非 canonical
                  // （macOS 的 `/tmp` 与 `/private/tmp` 同指一处）。因此只对「持久化输入」
                  // 做一次归一，再与清单比一次 —— 清单侧不需要第二次比对：归一之后
                  // 同一单元只有一种形态，多一次比对就是第二种身份判据。
                  const canonical = await canonicalWorktreePath(activeId, restoredWtPath).catch(
                    () => restoredWtPath,
                  );
                  if (!active) return;
                  const wt = branchInfo.worktrees.find((w) => w.path === canonical);
                  if (wt) {
                    store.markWorkspaceOpened(activeId, wt.path, wt.branch);
                    store.setActiveWorkspace(activeId, wt.path, wt.branch);
                  } else {
                    // 清单里认不出 ⇒ 该 worktree 已被删除（在别处删的，或 session 存的是
                    // 已失效路径）。**不写激活态** ⇒ 停在主仓。
                    //
                    // 判死点归属（C4 / prd R2.2）：旧实现在这里先写上路径、再交给
                    // `useAppShellData` 的 render-time 清单校验回落 —— 那等于给「谁在看」
                    // 加一个由渲染驱动的第二判死点。现在唯一有资格判「它还在不在」的就是
                    // 刚读完权威清单的这一刻（一次性），而不是每一次渲染。
                    console.warn(
                      '[worktree] restored workspace is gone, staying on main:',
                      canonical,
                    );
                  }
                }
              })
              .catch((err) => {
                if (active) reportFrontendError('session.gitBranchInfo', err);
              });
          }
        }

        finishInitializing();
      })
      .catch((err) => {
        // load_session 失败（纯浏览器环境 / session 文件损坏 / IPC 错误）：
        // 必须同样退出 splash，否则 initializing 永远为 true（splash 永挂）
        if (!active) return;
        console.error('[Bootstrap] load_session failed:', err);
        reportFrontendError('session.loadSession', err);
        finishInitializing();
      });

    return () => {
      active = false;
      clearTimeout(hardTimeout);
    };
  }, [loadProjects, restoreWorktreeState]);

  return { initialSidebarWidth, initializing };
}
