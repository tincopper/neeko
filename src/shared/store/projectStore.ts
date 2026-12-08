import { create } from 'zustand';

import type { FileChange, GitStatusSnapshot, Project } from '@/shared/types';
import type { ProjectId, WorkspaceKey } from '@/shared/utils/workspaceRef';

/** 打开 IDE 用的最小投影（项目卡片回传）。 */
interface IdeProject {
  id: string;
  selected_ide: string | null;
}

function noop(): void {
  /* overridden in useLocalProjects */
}

/**
 * 一个Workspace（主仓或某个 linked worktree）的 git status。
 *
 * 与后端 `GitStatusSnapshot` 同形：`workspace_key` 是 [`WorkspaceKey`] 的字符串形态，
 * `version` 在该单元内单调递增。**per-project 的 `git_info` 不再持有 changed_files** ——
 * 未提交变更是 per-工作树 的事实（HEAD / index / workdir 各自独立）。
 */
export type WorkspaceStatus = GitStatusSnapshot;

interface ProjectStoreState {
  projects: Project[];
  activeProjectId: ProjectId | null;
  activeProject: Project | null;
  isTerminalView: boolean;
  /**
   * 各Workspace的权威 status，键为 `WorkspaceSession.of(projectId, worktreePath).key`（≡ 本仓 key）。
   *
   * **缺失 = 未知**（该单元未挂载 / 刚被切走 / 非 git）—— 消费端必须渲染空态或加载态，
   * 严禁把「未知」当「无变更」或直接沿用上一个单元的数据：那正是本次根治的症状形态。
   */
  statuses: Record<string, WorkspaceStatus>;
  /**
   * changed_files 的**唯一**写入口（内含 version gate）。
   *
   * 门控规则只有一条：`version` 必须严格大于已应用的版本（同一单元）。没有
   * 「version=0 恒放行」、「allowEqual 同版本也放行」这类分支 —— 那两条正是
   * pull 结果覆盖 push 快照（串数据）的入口。生产者一律（含 pull 计算的 WSL/SSH）
   * 都保证 version 前进。
   *
   * **返回值**：快照被接受为 `true`、被 version gate 拒绝为 `false`。消费同一份快照的
   * 其他派生值（如 `gitStore.aheadBehind`）必须据此决定是否跟进，否则被拒的陈旧快照
   * 会把徽标打回去（事件回调里曾无条件写入）。
   */
  applyStatus: (snapshot: WorkspaceStatus) => boolean;
  /** 作废一个单元（离开视图 / 后端 unwatch）：槽位不得残留可被渲染的旧数据。 */
  invalidateStatus: (workspaceKey: WorkspaceKey | string) => void;
  selectProject: (id: ProjectId) => void;
  openIde: (project: IdeProject) => void;
  setProjectIde: (projectId: ProjectId, ideCommand: string | null) => void;
}

export const useProjectStore = create<ProjectStoreState>((set) => ({
  projects: [],
  activeProjectId: null,
  activeProject: null,
  isTerminalView: false,

  statuses: {},

  applyStatus: (snapshot) => {
    let applied = false;
    set((state) => {
      const prev = state.statuses[snapshot.workspace_key];
      if (prev && snapshot.version <= prev.version) return state;
      applied = true;
      const next: Partial<ProjectStoreState> = {
        statuses: { ...state.statuses, [snapshot.workspace_key]: snapshot },
      };
      // 主仓单元的 HEAD 投影到项目卡片（`git_info.current_branch` 的唯一写者）。
      // worktree 的分支不进这里 —— 它属于该单元的槽位，视图经 selectBranch 读取。
      if (snapshot.worktree_path === null) {
        const owner = snapshot.project_id;
        next.projects = state.projects.map((p) =>
          p.id === owner && p.git_info && p.git_info.current_branch !== snapshot.branch
            ? { ...p, git_info: { ...p.git_info, current_branch: snapshot.branch } }
            : p,
        );
        if (state.activeProjectId === owner) {
          const updated = next.projects.find((p) => p.id === owner) ?? null;
          next.activeProject = updated ?? state.activeProject;
        }
      }
      return next;
    });
    return applied;
  },

  invalidateStatus: (workspaceKey) =>
    set((state) => {
      if (!(workspaceKey in state.statuses)) return state;
      const rest = { ...state.statuses };
      delete rest[workspaceKey];
      return { statuses: rest };
    }),

  selectProject: noop,
  openIde: noop,
  setProjectIde: noop,
}));

// ── selectors（消费端唯一读取口；不得绕过它们直接摸 statuses）──
// 「不得绕过」已由护栏 `check_workspace_identity` 的判据 7 强制：生产代码里
// `projectStore.statuses` 直读（或解构 `{ statuses }`）命中即违规，白名单仅本文件。

export function selectStatus(
  state: ProjectStoreState,
  workspaceKey: WorkspaceKey | string,
): WorkspaceStatus | undefined {
  return state.statuses[String(workspaceKey)];
}

/** 该单元是否已有权威状态。
 *
 * 用于区分「未知」（未挂载 / 刚被切走）与「已知且干净」（`entries` 为空数组）——
 * 两者不得混同（把未知当干净正是本次根治的症状形态）。
 */
export function selectHasStatus(
  state: ProjectStoreState,
  workspaceKey: WorkspaceKey | string,
): boolean {
  return String(workspaceKey) in state.statuses;
}

/** 某单元的变更条目；`undefined` = 未知（未挂载），空数组 = 确实干净。 */
export function selectEntries(
  state: ProjectStoreState,
  workspaceKey: WorkspaceKey | string,
): FileChange[] | undefined {
  return selectStatus(state, workspaceKey)?.entries;
}

export function selectBranch(
  state: ProjectStoreState,
  workspaceKey: WorkspaceKey | string,
): string {
  return selectStatus(state, workspaceKey)?.branch ?? '';
}

/**
 * 从项目投影里删掉一批项目（激活态同步清空 —— 删掉的不能还是「当前项目」）。
 *
 * 写操作只有这一个入口：先删后端、再删投影，投影侧不得留下「后端没了、前端还在」
 * 的半态，也不得各自拼一遍 `activeProjectId` 的清理（那是最容易漏的一处）。
 */
export function dropProjectsFromStore(projectIds: readonly string[]): void {
  const doomed = new Set<string>(projectIds);
  if (doomed.size === 0) return;
  useProjectStore.setState((state) => ({
    projects: state.projects.filter((p) => !doomed.has(p.id)),
    activeProjectId:
      state.activeProjectId && doomed.has(state.activeProjectId) ? null : state.activeProjectId,
    activeProject:
      state.activeProject && doomed.has(state.activeProject.id) ? null : state.activeProject,
  }));
}

/**
 * 由项目根路径反查项目身份。
 *
 * 用途：某些事实按 `projectPath` 定址（LSP 诊断切片），而「当前占用哪个底部面板」这类
 * **项目级**状态按 `ProjectId` 分槽 —— 消费点必须经这里换算，而不是自造路径归一
 * （红线 12）或按裸 path 另存一份项目映射。
 *
 * 未命中返回 `null`：调用方据此 no-op（不猜一个项目去占它的槽位）。
 */
export function selectProjectIdByPath(
  state: Pick<ProjectStoreState, 'projects'>,
  projectPath: string | null,
): ProjectId | null {
  if (!projectPath) return null;
  return state.projects.find((project) => project.path === projectPath)?.id ?? null;
}
