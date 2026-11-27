/**
 * `useRunTeamWorkItem`：**Dispatch to team** 的动作面。
 *
 * 断言只钉三件事：
 * 1. **队长候选来自后端**（前端不复刻准入判据）；
 * 2. **指令文本与 single 档同源**（`renderWorkItemInstruction` 的逐字输出）；
 * 3. **什么都没发生时一个 IPC 都不发**（没有项目 / 队长不可启动 / 连点）。
 *
 * 第 3 条是这一档最容易退化的地方：一个「必然被拒的请求」在前端看起来和成功一样
 * （按钮亮着、toast 说"正在启动"），而用户等的是一个永远不会出现的团队。
 */
import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const workItemsApi = vi.hoisted(() => ({ dispatchWorkItemToTeam: vi.fn() }));
const teamApi = vi.hoisted(() => ({ fetchLaunchableAgents: vi.fn() }));

vi.mock('../../api/workItemsApi', () => workItemsApi);
vi.mock('../../../agent-team/api/teamApi', () => teamApi);

import { useProjectStore } from '@/shared/store/projectStore';
import { useWorkspaceStore } from '@/shared/store/workspaceStore';
import type { LaunchableAgent } from '@/shared/types/team';
import { WorkspaceSession, type ProjectId } from '@/shared/utils/workspaceRef';
import { createProject } from '@/testing/factories';

import type { WorkItem } from '../../types';
import { renderWorkItemInstruction } from '../../utils/workItemInstruction';
import { defaultTeamLeadId, startableLeadIds, useRunTeamWorkItem } from '../useRunTeamWorkItem';

const PROJECT_ID = 'p1';
const ROOT = '/repo';

function item(overrides: Partial<WorkItem> = {}): WorkItem {
  return {
    id: 'wi_1',
    projectId: PROJECT_ID,
    title: '修复登录态过期',
    body: '令牌过期后没有跳登录',
    stage: 'Ready',
    priority: 'p1',
    labels: ['bug'],
    assignee: 'tincopper',
    createdAt: 1,
    updatedAt: 2,
    ...overrides,
  };
}

function launchable(agentId: string, refusal: string | null = null): LaunchableAgent {
  return { agentId, refusal } as LaunchableAgent;
}

function mount(projectId: string | null = PROJECT_ID, showToast = vi.fn()) {
  const view = renderHook(() => useRunTeamWorkItem(projectId, showToast));
  return { ...view, showToast };
}

beforeEach(() => {
  workItemsApi.dispatchWorkItemToTeam.mockReset();
  teamApi.fetchLaunchableAgents.mockReset();

  workItemsApi.dispatchWorkItemToTeam.mockResolvedValue({
    teamId: 'tm_1',
    teamName: 'refactor',
    leadAgentId: 'claude-code',
    run: null,
    warning: null,
  });
  teamApi.fetchLaunchableAgents.mockResolvedValue([
    launchable('claude-code'),
    launchable('omp', 'no MCP surface'),
  ]);

  const project = createProject({
    id: PROJECT_ID as ProjectId,
    path: ROOT,
    selected_agents: ['claude-code'],
  });
  useProjectStore.setState({
    projects: [project],
    activeProjectId: PROJECT_ID as ProjectId,
    activeProject: project,
  });
});

describe('startableLeadIds', () => {
  it('只收 refusal === null 的行（与后端准入表同一个判据）', () => {
    expect(
      startableLeadIds([launchable('a'), launchable('b', 'no MCP surface'), launchable('c')]),
    ).toEqual(['a', 'c']);
  });

  it('清单还没拿到 / 形状不对时是空集合（不是「全都可以」）', () => {
    expect(startableLeadIds(null)).toEqual([]);
    // 未注册的命令在某些桩实现里返回 `undefined` —— 不能让它把面板炸掉，也不能当成放行。
    expect(startableLeadIds(undefined as unknown as LaunchableAgent[])).toEqual([]);
  });
});

describe('defaultTeamLeadId', () => {
  it('项目 selected_agents[0] 可启动就用它', () => {
    expect(defaultTeamLeadId(PROJECT_ID, ['opencode', 'claude-code'])).toBe('claude-code');
  });

  it('项目缺省不可启动就收敛到第一个可启动的（不留一个必然被拒的灰按钮）', () => {
    expect(defaultTeamLeadId(PROJECT_ID, ['omp', 'opencode'])).toBe('omp');
    useProjectStore.setState({
      projects: [createProject({ id: PROJECT_ID as ProjectId, selected_agents: ['omp'] })],
      activeProjectId: PROJECT_ID as ProjectId,
    });
    expect(defaultTeamLeadId(PROJECT_ID, ['opencode'])).toBe('opencode');
  });

  it('一个都起不来时是 null', () => {
    expect(defaultTeamLeadId(PROJECT_ID, [])).toBeNull();
  });

  it('项目 id 不存在时不回落到当前项目的 selected_agents', () => {
    useProjectStore.setState({
      activeProject: createProject({ id: PROJECT_ID as ProjectId, selected_agents: ['omp'] }),
    });
    expect(defaultTeamLeadId('missing-project', ['claude-code', 'omp'])).toBe('claude-code');
  });
});

describe('useRunTeamWorkItem — 成功链路', () => {
  it('带同一段工作项指令 + 当前 Workspace 根派活', async () => {
    const { result } = mount();
    await act(async () => {
      await Promise.resolve();
    });

    let dispatched: unknown = null;
    await act(async () => {
      dispatched = await result.current.dispatch(item(), 'claude-code');
    });

    expect(dispatched).toMatchObject({ teamId: 'tm_1' });
    expect(workItemsApi.dispatchWorkItemToTeam).toHaveBeenCalledExactlyOnceWith({
      workItemId: 'wi_1',
      projectId: PROJECT_ID,
      agentId: 'claude-code',
      projectPath: ROOT,
      // 主 checkout ⇒ `null`（不是空串：后端用它区分「没给」与「给了个空树」）。
      workspaceWorktree: null,
      teamName: null,
      // 与 `run-single` **逐字相同**的意图文本（同一份渲染函数）。
      initialPrompt: renderWorkItemInstruction(item()),
    });
  });

  it('工作树单元派活时把工作树分量一起交出去（身份的另一半）', async () => {
    const worktree = '/worktrees/feature';
    // 只铺这一维：`selectActiveCheckoutPath` 是唯一的读取点，其余字段与本用例无关。
    useWorkspaceStore.setState({
      byProject: { [PROJECT_ID]: { activePath: worktree } as never },
    });
    expect(WorkspaceSession.of(PROJECT_ID as ProjectId, worktree).worktreePath).toBe(worktree);

    const { result } = mount();
    await act(async () => {
      await Promise.resolve();
    });
    await act(async () => {
      await result.current.dispatch(item(), 'claude-code');
    });

    expect(workItemsApi.dispatchWorkItemToTeam).toHaveBeenCalledWith(
      expect.objectContaining({ workspaceWorktree: worktree }),
    );
  });
});

describe('useRunTeamWorkItem — 部分成功与失败', () => {
  it('有 warning 时原样 toast（不把部分成功说成成功）', async () => {
    const warning = 'team `tm_1` is open and its lead is running, but the context failed';
    workItemsApi.dispatchWorkItemToTeam.mockResolvedValue({
      teamId: 'tm_1',
      teamName: 'refactor',
      leadAgentId: 'claude-code',
      run: null,
      warning,
    });

    const { result, showToast } = mount();
    await act(async () => {
      await Promise.resolve();
    });
    let dispatched: unknown = null;
    await act(async () => {
      dispatched = await result.current.dispatch(item(), 'claude-code');
    });

    expect(showToast).toHaveBeenCalledWith(warning, 'error');
    // 结果照常返回：团队是真实存在的，调用方要靠 `teamId` 去刷新记录。
    expect(dispatched).toMatchObject({ teamId: 'tm_1', warning });
  });

  it('后端整体拒绝：toast 原文，返回 null', async () => {
    workItemsApi.dispatchWorkItemToTeam.mockRejectedValue(new Error('no MCP surface'));

    const { result, showToast } = mount();
    await act(async () => {
      await Promise.resolve();
    });
    let dispatched: unknown = 'sentinel';
    await act(async () => {
      dispatched = await result.current.dispatch(item(), 'claude-code');
    });

    expect(dispatched).toBeNull();
    expect(showToast).toHaveBeenCalledWith(expect.stringContaining('no MCP surface'), 'error');
  });
});

describe('useRunTeamWorkItem — 什么都不会发生的那几种情况', () => {
  it('没有绑定项目：一个 IPC 都不发', async () => {
    const { result, showToast } = mount(null);
    await act(async () => {
      await Promise.resolve();
    });

    await act(async () => {
      expect(await result.current.dispatch(item(), 'claude-code')).toBeNull();
    });

    expect(workItemsApi.dispatchWorkItemToTeam).not.toHaveBeenCalled();
    expect(showToast).toHaveBeenCalledWith(expect.stringContaining('No active project'), 'error');
  });

  it('选中的 CLI 不可当队长：不发 IPC（后端会拒，没必要多一个往返）', async () => {
    const { result, showToast } = mount();
    await act(async () => {
      await Promise.resolve();
    });

    await act(async () => {
      expect(await result.current.dispatch(item(), 'omp')).toBeNull();
    });

    expect(workItemsApi.dispatchWorkItemToTeam).not.toHaveBeenCalled();
    expect(showToast).toHaveBeenCalledWith(expect.stringContaining('cannot lead a team'), 'error');
  });

  it('连点：同一 tick 的第二次调用被同步闩拦住（只发一次 IPC）', async () => {
    let resolveFirst: (value: unknown) => void = () => {};
    workItemsApi.dispatchWorkItemToTeam.mockReturnValue(
      new Promise((resolve) => {
        resolveFirst = resolve;
      }),
    );

    const { result } = mount();
    await act(async () => {
      await Promise.resolve();
    });

    let second: unknown = 'sentinel';
    await act(async () => {
      const first = result.current.dispatch(item(), 'claude-code');
      second = await result.current.dispatch(item(), 'claude-code');
      resolveFirst({
        teamId: 'tm_1',
        teamName: 'refactor',
        leadAgentId: 'claude-code',
        run: null,
        warning: null,
      });
      await first;
    });

    expect(second).toBeNull();
    expect(workItemsApi.dispatchWorkItemToTeam).toHaveBeenCalledTimes(1);
  });
});
