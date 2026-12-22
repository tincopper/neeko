/**
 * `TasksPanelWrapper` 的**跨域接线**：Tasks 面板里点 [Open team] 之后到底做了什么。
 *
 * 面板组件被替换成一个只上报 `onOpenTeam` 的桩 —— 这里要钉的不是看板怎么渲染（那是
 * `TasksPanel` 自己的测试），而是「那一个回调被交给谁」：
 *
 * ```text
 * target.projectId + target.workspaceWorktree → activateUnit（唯一铸点）
 *   → useTeamStore.openTeam(teamId)（面板的数据入口）
 *   → useDockStore.activateView(panelView('team'))（把面板真的调到屏幕上）
 * ```
 *
 * 三条断言各自挡住一类真实缺陷：
 * - 用**当前激活项目**替代团队自己的项目 ⇒ 面板与终端落到另一棵树（`unit:` 那一条）；
 * - 忘了 `openTeam` ⇒ 面板打开了但显示的是上一个队（或空态）；
 * - 忘了 `activateView` ⇒ store 改了、屏幕上什么都没动。
 */
import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const target = vi.hoisted(() => ({ current: null as unknown }));

vi.mock('@/features/work-items', () => ({
  TasksPanel: ({
    onOpenTeam,
    maximized,
    canMaximize,
    onToggleMaximize,
  }: {
    onOpenTeam?: (value: unknown) => void;
    maximized?: boolean;
    canMaximize?: boolean;
    onToggleMaximize?: () => void;
  }) => (
    <div>
      <button type="button" onClick={() => onOpenTeam?.(target.current)}>
        open team
      </button>
      <span
        data-testid="layout-props"
        data-maximized={String(maximized)}
        data-can-maximize={String(canMaximize)}
      />
      <button type="button" onClick={onToggleMaximize}>
        toggle maximize
      </button>
    </div>
  ),
}));

import { useTeamStore } from '@/features/agent-team/store/teamStore';
import type { TeamRunTarget } from '@/features/work-items/types';
import { panelView } from '@/shared/dock';
import { useDockStore } from '@/shared/store/dockStore';
import { useProjectStore } from '@/shared/store/projectStore';
import { useWorkspaceStore } from '@/shared/store/workspaceStore';
import type { ProjectId } from '@/shared/utils/workspaceRef';
import { createProject } from '@/testing/factories';
import { createProjectActionsWrapper } from '@/testing/ProjectActionsTestUtils';

import TasksPanelWrapper from '../TasksPanelWrapper';

const ACTIVE = 'p_active' as ProjectId;
const TEAM_PROJECT = 'p_team' as ProjectId;
const WORKTREE = '/worktrees/refactor';

const originalSetActiveWorkspace = useWorkspaceStore.getState().setActiveWorkspace;
const originalActivateView = useDockStore.getState().activateView;

function teamTarget(overrides: Partial<TeamRunTarget> = {}): TeamRunTarget {
  return {
    teamId: 'tm_1',
    teamName: 'refactor',
    projectId: TEAM_PROJECT,
    workspaceWorktree: WORKTREE,
    ...overrides,
  };
}

beforeEach(() => {
  target.current = teamTarget();
  useDockStore.setState({ activateView: originalActivateView });
  useTeamStore.setState({ teamId: null, snapshot: null, loading: false, error: null });
  useWorkspaceStore.setState({
    byProject: {},
    activeTeam: null,
    setActiveWorkspace: originalSetActiveWorkspace,
  });
  useProjectStore.setState({
    projects: [createProject({ id: ACTIVE }), createProject({ id: TEAM_PROJECT })] as never,
    activeProjectId: ACTIVE,
  });
});

describe('TasksPanelWrapper — 铺满布局 props 接线', () => {
  /**
   * wrapper 只做**透传**：铺满状态的所有者是中心区（`AppCenter`），wrapper 不认识它。
   * 判据是「注入什么就转交什么」，且默认值让 dock registry 的无 props 渲染退回分栏态。
   */
  it('把 maximized / canMaximize / onToggleMaximize 原样转交给面板', () => {
    const onToggleMaximize = vi.fn();

    render(<TasksPanelWrapper maximized canMaximize onToggleMaximize={onToggleMaximize} />, {
      wrapper: createProjectActionsWrapper(),
    });

    const props = screen.getByTestId('layout-props');
    expect(props).toHaveAttribute('data-maximized', 'true');
    expect(props).toHaveAttribute('data-can-maximize', 'true');

    fireEvent.click(screen.getByRole('button', { name: 'toggle maximize' }));
    expect(onToggleMaximize).toHaveBeenCalledTimes(1);
  });

  it('无 props 渲染（dock registry）时退回分栏态且无铺满入口', () => {
    render(<TasksPanelWrapper />, { wrapper: createProjectActionsWrapper() });

    const props = screen.getByTestId('layout-props');
    expect(props).toHaveAttribute('data-maximized', 'false');
    expect(props).toHaveAttribute('data-can-maximize', 'false');
  });
});

describe('TasksPanelWrapper — [Open team] 的跨域接线', () => {
  it('先切到团队自己的单元，再 openTeam，最后 activateView(team)', async () => {
    const order: string[] = [];
    const seen: string[] = [];
    useWorkspaceStore.setState({
      setActiveWorkspace: (projectId, path, branch) => {
        seen.push(`${projectId}:${path ?? 'main'}`);
        originalSetActiveWorkspace(projectId, path, branch);
      },
    });
    useDockStore.setState({
      activateView: (view) => {
        order.push(`view:${view}`);
        originalActivateView(view);
      },
    });
    const openTeam = vi.spyOn(useTeamStore.getState(), 'openTeam').mockImplementation(() => {
      order.push('openTeam');
      return Promise.resolve();
    });

    render(<TasksPanelWrapper />, { wrapper: createProjectActionsWrapper() });
    fireEvent.click(screen.getByRole('button', { name: 'open team' }));
    // `activateUnit` 是 async：`openTeam` / `activateView` 落在它 resolve 之后的那一帧。
    await act(async () => {
      await Promise.resolve();
    });

    // 单元来自**团队自己的**项目与工作树（不是当前激活的 `p_active`）。
    expect(seen).toEqual([`${TEAM_PROJECT}:${WORKTREE}`]);
    expect(order).toEqual(['openTeam', `view:${panelView('team')}`]);
    expect(openTeam).toHaveBeenCalledWith('tm_1');

    openTeam.mockRestore();
  });

  it('主 checkout 团队：工作树分量为 null 时切到主仓（不是跳过切换）', async () => {
    target.current = teamTarget({ workspaceWorktree: null });
    const seen: string[] = [];
    useWorkspaceStore.setState({
      setActiveWorkspace: (projectId, path, branch) => {
        seen.push(`${projectId}:${path ?? 'main'}`);
        originalSetActiveWorkspace(projectId, path, branch);
      },
    });
    const openTeam = vi.spyOn(useTeamStore.getState(), 'openTeam').mockResolvedValue(undefined);

    render(<TasksPanelWrapper />, { wrapper: createProjectActionsWrapper() });
    fireEvent.click(screen.getByRole('button', { name: 'open team' }));
    // `activateUnit` 是 async：`openTeam` / `activateView` 落在它 resolve 之后的那一帧。
    await act(async () => {
      await Promise.resolve();
    });

    expect(seen).toEqual([`${TEAM_PROJECT}:main`]);
    expect(openTeam).toHaveBeenCalledWith('tm_1');

    openTeam.mockRestore();
  });
});
