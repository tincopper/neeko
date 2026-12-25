/**
 * `WorkItemRunsSection`：执行区的**Actions**与**跳转**（`run-single` 落地的两块）。
 *
 * 这里**不 mock 终端端口**：整条链路的要点就是「点击 → 真的在 store 里多一个 terminal tab →
 * 记录指向它 → 点 Open 能切回去"。把 `createTaskTerminal` mock 掉，就只剩「我们调用了自己写的
 * 函数"，而 tab 空间键写错（自己拼 `projectId` 而不是 `activeWorkspaceSession().key`）这类
 * 缺陷会安静通过 —— 恰恰是这条链最容易错的地方。
 *
 * 只 mock 三个真 IPC 入口：agent 列表 / agent 配置 / 工作项 api。
 */
import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({
  listWorkItemRuns: vi.fn(),
  recordWorkItemRun: vi.fn(),
  // team 两档（dispatch / 刷新）。本文件不测团队分发，给空实现即可 —— 但**必须存在**：
  // `vi.mock` 的工厂是整块替换，漏一个导出会让组件在渲染期调到 `undefined`。
  dispatchWorkItemToTeam: vi.fn(),
  refreshWorkItemTeamRun: vi.fn(),
}));
const agentApi = vi.hoisted(() => ({ listAgents: vi.fn(), getAgent: vi.fn() }));

const teamApi = vi.hoisted(() => ({ fetchLaunchableAgents: vi.fn() }));

vi.mock('../../api/workItemsApi', () => api);
vi.mock('../../../agent/api/agentApi', () => agentApi);
vi.mock('../../../agent-team/api/teamApi', () => teamApi);

import { useEditorStore } from '@/shared/store/editorStore';
import { useLiveSessionsStore } from '@/shared/store/liveSessionsStore';
import { useProjectStore } from '@/shared/store/projectStore';
import { activeWorkspaceSession } from '@/shared/store/workspaceStore';
import type { SessionState, SessionView } from '@/shared/types/liveSessions';
import type { ProjectId } from '@/shared/utils/workspaceRef';
import { flushMicrotasks } from '@/testing/async';
import { createAgent, createProject } from '@/testing/factories';

import type { TeamRunRefreshResult, TeamRunTarget, WorkItem, WorkItemRun } from '../../types';
import type { TranscriptTarget } from '../../utils/runStatus';
import WorkItemRunsSection from '../WorkItemRunsSection';

const PROJECT_ID = 'p1';
const SPACE = activeWorkspaceSession(PROJECT_ID as ProjectId).key;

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

function run(overrides: Partial<WorkItemRun> = {}): WorkItemRun {
  return {
    id: 'run_1',
    workItemId: 'wi_1',
    mode: 'single',
    ref: { kind: 'session', id: 'tab_1', sub: null },
    snapshot: { state: 'running', label: 'OpenCode', capturedAt: 1_700_000_000_000 },
    createdAt: 1_700_000_000_000,
    ...overrides,
  };
}

function tabsInSpace() {
  return useEditorStore.getState().tabs[SPACE]?.tabs ?? [];
}

function mountSection(
  showToast = vi.fn(),
  projectId: string | null = PROJECT_ID,
  onOpenTeam?: (target: TeamRunTarget) => void,
  onOpenTranscript?: (target: TranscriptTarget) => void,
) {
  render(
    <WorkItemRunsSection
      item={item()}
      projectId={projectId}
      showToast={showToast}
      onOpenTeam={onOpenTeam}
      onOpenTranscript={onOpenTranscript}
    />,
  );
  return showToast;
}

function teamRun(overrides: Partial<WorkItemRun> = {}): WorkItemRun {
  return run({
    id: 'run_team',
    mode: 'team',
    ref: { kind: 'team', id: 'tm_1', sub: null },
    snapshot: { state: 'running', label: 'refactor', capturedAt: 1_700_000_000_000 },
    ...overrides,
  });
}

function liveSession(
  state: SessionState,
  nativeSessionId: string | null = 'native-1',
): SessionView {
  return {
    sessionId: 'pty_1',
    kind: 'terminal',
    attribution: { kind: 'user' },
    agentId: 'opencode',
    workspaceKey: SPACE,
    title: 'OpenCode',
    titleSource: 'prompt',
    state,
    startedAt: '2026-11-27T10:00:00Z',
    updatedAt: '2026-11-27T10:00:00Z',
    turnCount: 1,
    hasUserInput: true,
    dockedOnly: false,
    nativeSessionId,
  };
}

function teamTarget(overrides: Partial<TeamRunTarget> = {}): TeamRunTarget {
  return {
    teamId: 'tm_1',
    teamName: 'refactor',
    projectId: 'p_team',
    workspaceWorktree: '/worktrees/refactor',
    ...overrides,
  };
}

beforeEach(() => {
  useEditorStore.setState({ tabs: {}, editorLayout: {} });
  useLiveSessionsStore.setState({ version: 0, sessions: [], hydratedAt: null });
  api.listWorkItemRuns.mockReset();
  api.recordWorkItemRun.mockReset();
  agentApi.listAgents.mockReset();
  agentApi.getAgent.mockReset();

  api.listWorkItemRuns.mockResolvedValue([]);
  teamApi.fetchLaunchableAgents.mockReset();
  api.dispatchWorkItemToTeam.mockReset();
  api.refreshWorkItemTeamRun.mockReset();

  teamApi.fetchLaunchableAgents.mockResolvedValue([
    { agentId: 'claude-code', refusal: null },
    { agentId: 'omp', refusal: 'no MCP surface' },
  ]);
  api.dispatchWorkItemToTeam.mockResolvedValue({
    teamId: 'tm_1',
    teamName: 'refactor',
    leadAgentId: 'claude-code',
    run: teamRun(),
    warning: null,
  });
  // 默认「团队已不可查」：没写这条用例时，team 记录的 Open 是置灰的（诚实默认）。
  api.refreshWorkItemTeamRun.mockResolvedValue({
    run: teamRun({
      snapshot: { state: 'unknown', label: 'Team no longer available', capturedAt: 2 },
    }),
    target: null,
  } satisfies TeamRunRefreshResult);

  api.recordWorkItemRun.mockImplementation((params: { refId: string }) =>
    Promise.resolve(run({ ref: { kind: 'session', id: params.refId, sub: null } })),
  );
  agentApi.listAgents.mockResolvedValue([
    // 与内置配置同形：opencode 声明了**交互式 prefill**（`--prompt`），所以「Run with agent」
    // 走「一条命令」形态（`opencode --prompt '…'`）。没有这一项的 CLI 走
    // `initialPrompt`（开 TUI 再投递），见 `useRunSingleWorkItem.test`。
    createAgent({
      id: 'opencode',
      name: 'OpenCode',
      command: 'opencode',
      interactive_prompt_args: ['--prompt'],
    }),
    // 没有命令的 agent column进下拉等于给用户一个「点了才知道不行"的选项。
    createAgent({ id: 'mockAgent', name: 'Mock', command: '' }),
  ]);
  agentApi.getAgent.mockResolvedValue(
    createAgent({
      id: 'opencode',
      name: 'OpenCode',
      command: 'opencode',
      interactive_prompt_args: ['--prompt'],
    }),
  );

  const project = createProject({
    id: PROJECT_ID as ProjectId,
    selected_agents: ['opencode'],
  });
  useProjectStore.setState({
    projects: [project],
    activeProjectId: PROJECT_ID as ProjectId,
    activeProject: project,
  });
});

describe('WorkItemRunsSection — agent 下拉', () => {
  it('只列有 command 的 agent，缺省选项目 selected_agents[0]', async () => {
    mountSection();

    const select = screen.getByRole('combobox', { name: 'Select agent' });
    await act(async () => {
      await flushMicrotasks();
    });
    expect(within(select).getAllByRole('option')).toHaveLength(1);
    expect(within(select).getByRole('option', { name: 'OpenCode' })).toBeInTheDocument();
    expect(within(select).queryByRole('option', { name: 'Mock' })).not.toBeInTheDocument();
    expect(select).toHaveValue('opencode');
  });

  it('缺省 agent 不在候选列表里时补成选项（否则 select 的 value 是空的）', async () => {
    useProjectStore.setState({
      projects: [createProject({ id: PROJECT_ID as ProjectId, selected_agents: ['custom'] })],
    });
    mountSection();

    const select = screen.getByRole('combobox', { name: 'Select agent' });
    await act(async () => {
      await flushMicrotasks();
    });
    expect(select).toHaveValue('custom');
    expect(within(select).getByRole('option', { name: 'custom' })).toBeInTheDocument();
  });

  it('agent 列表拉不到：只有缺省项，但按钮**不禁用**（列表失败不等于功能不可用）', async () => {
    agentApi.listAgents.mockRejectedValue(new Error('ipc down'));
    mountSection();

    const select = screen.getByRole('combobox', { name: 'Select agent' });
    await act(async () => {
      await flushMicrotasks();
    });
    expect(within(select).getAllByRole('option')).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'Run with agent' })).toBeEnabled();
  });

  it('换一个 agent 就跑那一个（下拉的选择不被子组件的缺省值覆盖）', async () => {
    const user = userEvent.setup();
    agentApi.listAgents.mockResolvedValue([
      createAgent({ id: 'opencode', name: 'OpenCode', command: 'opencode' }),
      createAgent({ id: 'claude', name: 'Claude Code', command: 'claude' }),
    ]);
    agentApi.getAgent.mockResolvedValue(
      createAgent({ id: 'claude', name: 'Claude Code', command: 'claude' }),
    );
    mountSection();

    const select = screen.getByRole('combobox', { name: 'Select agent' });
    await act(async () => {
      await flushMicrotasks();
    });
    expect(within(select).getAllByRole('option')).toHaveLength(2);
    await user.selectOptions(select, 'claude');
    await user.click(screen.getByRole('button', { name: 'Run with agent' }));

    await act(async () => {
      await flushMicrotasks();
    });
    expect(agentApi.getAgent).toHaveBeenCalledWith('claude');
  });

  it('没有绑定项目：Run 置灰并说明原因（没有 tab 空间可落）', () => {
    mountSection(vi.fn(), null);

    const run = screen.getByRole('button', { name: 'Run with agent' });
    expect(run).toBeDisabled();
    expect(run).toHaveAttribute('title', 'No active project');
  });
});

describe('WorkItemRunsSection — Run with agent 全链路', () => {
  it('点一下：终端起来 → 写一条记录 → 列表刷新出这条记录', async () => {
    const user = userEvent.setup();
    mountSection();

    await user.click(screen.getByRole('button', { name: 'Run with agent' }));

    // 1) 终端真的建起来了，且命令里带着工作项的标题（指令前置）。
    await act(async () => {
      await flushMicrotasks();
    });
    expect(tabsInSpace()).toHaveLength(1);
    const [tab] = tabsInSpace();
    expect(tab.data.kind).toBe('terminal');
    if (tab.data.kind === 'terminal') {
      expect(tab.data.taskCommand).toContain('修复登录态过期');
      expect(tab.data.agentId).toBe('opencode');
    }

    // 2) 记录的指针就是这个 tab（terminal tab id，不是 PTY session id）。
    await act(async () => {
      await flushMicrotasks();
    });
    expect(api.recordWorkItemRun).toHaveBeenCalledTimes(1);
    expect(api.recordWorkItemRun).toHaveBeenCalledWith(
      expect.objectContaining({
        workItemId: 'wi_1',
        mode: 'single',
        refKind: 'session',
        refId: tab.id,
        runState: 'running',
      }),
    );

    // 3) 列表重读一次，新记录出现在 UI 上。
    await act(async () => {
      await flushMicrotasks();
    });
    expect(api.listWorkItemRuns).toHaveBeenCalledTimes(2);
    api.listWorkItemRuns.mockResolvedValue([
      run({ ref: { kind: 'session', id: tab.id, sub: null } }),
    ]);
    await user.click(screen.getByRole('button', { name: 'Refresh runs' }));

    await act(async () => {
      await flushMicrotasks();
    });
    const list = screen.getByRole('list', { name: 'Runs' });
    expect(within(list).getByText('OpenCode')).toBeInTheDocument();

    // 4) 记录指向的 tab 还在 ⇒ Open 可点（跳转本身由下面那条用例钉住）。
    expect(within(list).getByRole('button', { name: 'Open' })).toBeEnabled();
  });

  it('记录失败：toast 报原文、终端**不回滚**，并且仍然刷新记录列表', async () => {
    const user = userEvent.setup();
    api.recordWorkItemRun.mockRejectedValue(new Error('Invalid input: only single'));
    const showToast = mountSection();

    await user.click(screen.getByRole('button', { name: 'Run with agent' }));

    await act(async () => {
      await flushMicrotasks();
    });
    expect(showToast).toHaveBeenCalledWith(
      'Run started, but recording failed: Invalid input: only single',
      'error',
    );
    // 终端还在（关掉一个人的会话比没记上账更糟）。
    expect(tabsInSpace()).toHaveLength(1);
    // 刷新仍然发生：用户要能看到库里到底有没有。
    await act(async () => {
      await flushMicrotasks();
    });
    expect(api.listWorkItemRuns).toHaveBeenCalledTimes(2);
  });

  it('agent 缺命令：toast + 不建终端 + 不刷新记录', async () => {
    const user = userEvent.setup();
    agentApi.getAgent.mockResolvedValue(
      createAgent({ id: 'opencode', name: 'OpenCode', command: '' }),
    );
    const showToast = mountSection();

    await user.click(screen.getByRole('button', { name: 'Run with agent' }));

    await act(async () => {
      await flushMicrotasks();
    });
    expect(showToast).toHaveBeenCalledWith(
      'That agent is not installed or has no command',
      'error',
    );
    expect(tabsInSpace()).toHaveLength(0);
    expect(api.listWorkItemRuns).toHaveBeenCalledTimes(1);
  });
});

describe('WorkItemRunsSection — 执行状态来源', () => {
  /** 一条指向 `tab_1` 的 single 记录 + 那条 tab（live-session 由各用例自己决定）。 */
  function singleRunWithTab() {
    api.listWorkItemRuns.mockResolvedValue([
      run({
        snapshot: { state: 'done', label: 'stored snapshot', capturedAt: 1_700_000_000_000 },
      }),
    ]);
    useEditorStore.getState().addTab({
      id: 'tab_1',
      scope: { kind: 'workspace', session: activeWorkspaceSession(PROJECT_ID as ProjectId) },
      title: 'OpenCode',
      data: { kind: 'terminal', agentId: 'opencode', ptySessionId: 'pty_1' },
    });
  }

  it('single Run 展示 live-sessions 的 agent 状态，而不是存储快照状态', async () => {
    singleRunWithTab();
    useLiveSessionsStore.getState().apply({
      version: 1,
      sessions: [liveSession('awaitingApproval')],
    });

    mountSection();

    await act(async () => {
      await flushMicrotasks();
    });
    const list = screen.getByRole('list', { name: 'Runs' });
    const row = within(list).getByRole('listitem');
    expect(within(row).getByText('Awaiting approval')).toBeInTheDocument();
    expect(within(row).queryByText('Completed')).not.toBeInTheDocument();
  });

  /**
   * 快照还没 hydrate 时 `sessions` 是空数组 —— 不能把「还没拉到」当成「查过了没有」。
   *
   * 这两档一旦混用，启动窗口内所有 single 记录都会断一个假事实（「No longer available」）。
   */
  it('live-sessions 未 hydrate：不宣称任何状态（不说「已不可查」）', async () => {
    singleRunWithTab();

    mountSection();

    await act(async () => {
      await flushMicrotasks();
    });
    const list = screen.getByRole('list', { name: 'Runs' });
    const row = within(list).getByRole('listitem');
    expect(within(row).queryByText('No longer available')).not.toBeInTheDocument();
    expect(within(row).queryByText('Completed')).not.toBeInTheDocument();
    // 行本身还在（模式、时间、摘要照常可见），只是状态那一格留白。
    expect(within(row).getByText('single')).toBeInTheDocument();
  });

  it('已 hydrate 但执行域查不到该会话 ⇒ unknown（「已不可查」，不是 failed）', async () => {
    singleRunWithTab();
    useLiveSessionsStore.getState().apply({ version: 1, sessions: [] });

    mountSection();

    await act(async () => {
      await flushMicrotasks();
    });
    const list = screen.getByRole('list', { name: 'Runs' });
    const row = within(list).getByRole('listitem');
    expect(within(row).getByText('No longer available')).toBeInTheDocument();
  });
});

describe('WorkItemRunsSection — 动作区（2026-11-28）', () => {
  /**
   * 旧版把动作拆到行两端：陈旧的 ↻ 挤在「· Stale」后面（混在元信息中间），Open 单独贴行尾，
   * 而且一个是图标、一个是文字按钮。同一行的可点目标必须能一次扫到，形态也要一致 ——
   * 否则用户得先找「哪里能点」，再分辨两种长得不一样的按钮。
   */
  it('按钮全部图标化，且集中在行尾的同一个动作区里', async () => {
    // 默认 `capturedAt` 足够旧 ⇒ 陈旧态，三颗按钮（刷新 + transcript + 跳转）都在。
    api.listWorkItemRuns.mockResolvedValue([run()]);
    mountSection();

    await act(async () => {
      await flushMicrotasks();
    });
    const list = screen.getByRole('list', { name: 'Runs' });
    const row = within(list).getByRole('listitem');

    // 一个动作区，两颗按钮都在里面（不拆到行两端）。
    const zone = within(row).getByTestId('run-actions');
    expect(within(zone).getByRole('button', { name: 'Refresh run snapshot' })).toBeInTheDocument();
    expect(within(zone).getByRole('button', { name: 'Open' })).toBeInTheDocument();
    expect(within(zone).getByRole('button', { name: 'Open transcript' })).toBeInTheDocument();
    expect(within(row).getAllByRole('button')).toHaveLength(3);
    for (const button of within(zone).getAllByRole('button')) {
      expect(button).toHaveClass('size-6');
    }

    // 纯图标：可访问名来自 `aria-label`，行内没有任何可见的按钮文案。
    expect(within(row).queryByText('Open')).not.toBeInTheDocument();
    expect(within(row).queryByText('Open team')).not.toBeInTheDocument();

    // 「贴右」的机制：摘要是唯一吃剩余宽度的那一格，动作区因此被推到行尾。
    expect(within(row).getByText('OpenCode')).toHaveClass('flex-1');
  });
});

describe('WorkItemRunsSection — 跳转按钮', () => {
  it('tab 已关闭：Open 置灰并说明「该会话已关闭」（不给一个点了没反应的按钮）', async () => {
    api.listWorkItemRuns.mockResolvedValue([run()]);
    mountSection();

    await act(async () => {
      await flushMicrotasks();
    });
    const list = screen.getByRole('list', { name: 'Runs' });
    const open = within(list).getByRole('button', { name: 'Open' });
    expect(open).toBeDisabled();
    expect(open).toHaveAttribute('title', 'That session is closed');
  });

  it('tab 还在：Open 可点，点击切到那个 tab（tabKey 走 activeWorkspaceSession）', async () => {
    const user = userEvent.setup();
    api.listWorkItemRuns.mockResolvedValue([
      run({ ref: { kind: 'session', id: 'tab_a', sub: null } }),
    ]);
    // 先手工建两个 tab：`tab_a` 不是当前激活的那个，激活按钮才有可观测的效果。
    useEditorStore.getState().addTab({
      id: 'tab_a',
      scope: { kind: 'workspace', session: activeWorkspaceSession(PROJECT_ID as ProjectId) },
      title: 'A',
      data: { kind: 'terminal', agentId: 'opencode', status: 'Running', taskCommand: 'opencode' },
    });
    useEditorStore.getState().addTab({
      id: 'tab_b',
      scope: { kind: 'workspace', session: activeWorkspaceSession(PROJECT_ID as ProjectId) },
      title: 'B',
      data: { kind: 'terminal', agentId: 'opencode', status: 'Running', taskCommand: 'opencode' },
    });

    mountSection();

    await act(async () => {
      await flushMicrotasks();
    });
    const list = screen.getByRole('list', { name: 'Runs' });
    const open = within(list).getByRole('button', { name: 'Open' });
    expect(open).toBeEnabled();
    await user.click(open);

    const layout = useEditorStore.getState().editorLayout[SPACE];
    expect(layout.groups[layout.activeGroupId].activeTabId).toBe('tab_a');
  });

  it('flow 记录没有 Open（没有引擎也没有视图，不做假按钮）', async () => {
    api.listWorkItemRuns.mockResolvedValue([
      run({ id: 'run_flow', mode: 'flow', ref: { kind: 'flow', id: 'flow_1', sub: null } }),
    ]);
    mountSection();

    await act(async () => {
      await flushMicrotasks();
    });
    const list = screen.getByRole('list', { name: 'Runs' });
    expect(within(list).getAllByRole('listitem')).toHaveLength(1);
    // 连「Open」与「Open team」两个名字都不给：flow 这一档今天没有可跳的目标。
    expect(within(list).queryByRole('button', { name: /^Open/ })).not.toBeInTheDocument();
  });

  it('team 记录：Open team 用刷新带回的团队地址（不是当前激活项目）', async () => {
    api.listWorkItemRuns.mockResolvedValue([teamRun()]);
    api.refreshWorkItemTeamRun.mockResolvedValue({
      run: teamRun({ snapshot: { state: 'running', label: '1 open · 0/1 done', capturedAt: 3 } }),
      target: teamTarget(),
    } satisfies TeamRunRefreshResult);
    const user = userEvent.setup();
    const onOpenTeam = vi.fn();
    mountSection(vi.fn(), PROJECT_ID, onOpenTeam);

    await act(async () => {
      await flushMicrotasks();
    });
    const list = screen.getByRole('list', { name: 'Runs' });
    await act(async () => {
      await flushMicrotasks();
    });
    const open = within(list).getByRole('button', { name: 'Open team' });
    await act(async () => {
      await flushMicrotasks();
    });
    expect(open).toBeEnabled();
    await user.click(open);

    // 地址原样交出去：`projectId` 是**团队自己的**（`p_team`），与面板的 `p1` 不同。
    expect(onOpenTeam).toHaveBeenCalledWith(
      expect.objectContaining({ teamId: 'tm_1', projectId: 'p_team' }),
    );
    // 刷新后的快照即时生效（不必等整份列表重拉）。
    expect(within(list).getByText('1 open · 0/1 done')).toBeInTheDocument();
  });

  it('team 记录已被删除：Open team 置灰并说明（不弹错、不隐藏）', async () => {
    api.listWorkItemRuns.mockResolvedValue([teamRun()]);
    mountSection(vi.fn(), PROJECT_ID, vi.fn());

    await act(async () => {
      await flushMicrotasks();
    });
    const list = screen.getByRole('list', { name: 'Runs' });
    await act(async () => {
      await flushMicrotasks();
    });
    expect(within(list).getByText('Team no longer available')).toBeInTheDocument();
    expect(within(list).getByText('No longer available')).toBeInTheDocument();
    expect(within(list).queryByText('Failed')).not.toBeInTheDocument();
    const open = within(list).getByRole('button', { name: 'Open team' });
    expect(open).toBeDisabled();
    expect(open).toHaveAttribute('title', 'That team is no longer available');
  });

  it('陈旧快照提供手动刷新入口，并沿用详情级刷新动作', async () => {
    const user = userEvent.setup();
    const now = 1_700_000_000_000;
    vi.spyOn(Date, 'now').mockReturnValue(now);
    api.listWorkItemRuns.mockResolvedValue([
      run({ snapshot: { state: 'running', label: 'stale run', capturedAt: now - 60_001 } }),
    ]);
    mountSection();

    await act(async () => {
      await flushMicrotasks();
    });
    const list = screen.getByRole('list', { name: 'Runs' });
    expect(within(list).getByText('· Stale')).toBeInTheDocument();
    await user.click(within(list).getByRole('button', { name: 'Refresh run snapshot' }));

    expect(api.listWorkItemRuns).toHaveBeenCalledTimes(2);
  });

  it('未注入 onOpenTeam（独立渲染）：按钮置灰并说明原因', async () => {
    api.listWorkItemRuns.mockResolvedValue([teamRun()]);
    api.refreshWorkItemTeamRun.mockResolvedValue({
      run: teamRun(),
      target: teamTarget(),
    } satisfies TeamRunRefreshResult);
    mountSection();

    await act(async () => {
      await flushMicrotasks();
    });
    const list = screen.getByRole('list', { name: 'Runs' });
    await act(async () => {
      await flushMicrotasks();
    });
    const open = within(list).getByRole('button', { name: 'Open team' });
    await act(async () => {
      await flushMicrotasks();
    });
    expect(open).toHaveAttribute('title', 'The team panel is not available here');
  });
});

describe('WorkItemRunsSection — 密度与层级（2026-11-27 重排）', () => {
  it('记录使用柔和表面与留白，不使用外框和行间分割线', async () => {
    api.listWorkItemRuns.mockResolvedValue([run(), run({ id: 'run_2' })]);
    mountSection();

    await act(async () => {
      await flushMicrotasks();
    });
    const list = screen.getByRole('list', { name: 'Runs' });
    expect(list).toHaveClass('bg-bg-tertiary', 'gap-1', 'rounded-md');
    expect(list).not.toHaveClass('divide-y');
    expect(list).not.toHaveClass('border');
  });

  it('行是单行：元信息与摘要同一基线（不是上下两段）', async () => {
    api.listWorkItemRuns.mockResolvedValue([run()]);
    mountSection();

    await act(async () => {
      await flushMicrotasks();
    });
    const list = screen.getByRole('list', { name: 'Runs' });
    const [row] = within(list).getAllByRole('listitem');
    expect(row).toHaveClass('items-center');
    expect(row).not.toHaveClass('flex-col');
    // 摘要在同一行里吃剩余宽度（`truncate`），不是自己占一整段。
    expect(within(row).getByText('OpenCode')).toHaveClass('truncate');
  });

  it('标题带条数（一眼看出有几条执行记录）', async () => {
    api.listWorkItemRuns.mockResolvedValue([run(), run({ id: 'run_2' })]);
    mountSection();

    await act(async () => {
      await flushMicrotasks();
    });
    const heading = screen.getByRole('heading', { level: 4, name: /Runs/ });
    // JSX 里的换行不会变成空格：断言归一化后的文本（`Runs` + 计数）。
    expect(heading.textContent?.replace(/\s+/g, '')).toBe('Runs(2)');
  });
});

describe('WorkItemRunsSection — Dispatch to team', () => {
  it('队长候选只列可启动的 CLI；缺省选项目 selected_agents[0]', async () => {
    mountSection();
    await act(async () => {
      await Promise.resolve();
    });

    const lead = screen.getByRole('combobox', { name: 'Select lead CLI' });
    await act(async () => {
      await flushMicrotasks();
    });
    expect(within(lead).getAllByRole('option')).toHaveLength(1);
    expect(within(lead).getByRole('option', { name: 'claude-code' })).toBeInTheDocument();
    // 被拒的那个 CLI 不进候选（`refusal !== null` 的行前端不展示 —— 后端也不会放行）。
    expect(within(lead).queryByRole('option', { name: 'omp' })).not.toBeInTheDocument();
    expect(lead).toHaveValue('claude-code');
    expect(screen.getByRole('button', { name: 'Dispatch to team' })).toBeEnabled();
  });

  it('点一下：用同一段工作项指令派活，并重读记录列表', async () => {
    const user = userEvent.setup();
    api.listWorkItemRuns.mockResolvedValueOnce([]).mockResolvedValue([teamRun()]);
    mountSection();
    await act(async () => {
      await Promise.resolve();
    });

    await user.click(screen.getByRole('button', { name: 'Dispatch to team' }));

    expect(api.dispatchWorkItemToTeam).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        workItemId: 'wi_1',
        projectId: PROJECT_ID,
        agentId: 'claude-code',
        initialPrompt: expect.stringContaining('Title: 修复登录态过期'),
      }),
    );
    // 记录是跨端的另一份事实：不重读就不会出现在列表里。
    await act(async () => {
      await flushMicrotasks();
    });
    expect(screen.getByText('team')).toBeInTheDocument();
    expect(api.listWorkItemRuns).toHaveBeenCalledTimes(2);
  });

  it('部分成功（warning）：原样 toast，并且仍然重读（团队真的存在）', async () => {
    const warning = 'team `tm_1` is open and its lead is running, but the context failed';
    api.dispatchWorkItemToTeam.mockResolvedValue({
      teamId: 'tm_1',
      teamName: 'refactor',
      leadAgentId: 'claude-code',
      run: null,
      warning,
    });
    const user = userEvent.setup();
    const showToast = mountSection();
    await act(async () => {
      await Promise.resolve();
    });

    await user.click(screen.getByRole('button', { name: 'Dispatch to team' }));

    await act(async () => {
      await flushMicrotasks();
    });
    expect(showToast).toHaveBeenCalledWith(warning, 'error');
    expect(api.listWorkItemRuns).toHaveBeenCalledTimes(2);
  });

  it('一个可当队长的 CLI 都没有：按钮置灰、写明原因，且一次 IPC 都不发', async () => {
    teamApi.fetchLaunchableAgents.mockResolvedValue([
      { agentId: 'omp', refusal: 'no MCP surface' },
    ]);
    mountSection();
    await act(async () => {
      await Promise.resolve();
    });

    const dispatchButton = screen.getByRole('button', { name: 'Dispatch to team' });
    expect(dispatchButton).toBeDisabled();
    expect(screen.getByText(/No CLI can lead a team right now/)).toBeInTheDocument();
    // 队长下拉也说明「没有可启动的」，而不是一个空下拉。
    expect(
      within(screen.getByRole('combobox', { name: 'Select lead CLI' })).getByRole('option', {
        name: 'No launchable lead',
      }),
    ).toBeInTheDocument();
    expect(api.dispatchWorkItemToTeam).not.toHaveBeenCalled();
  });
});

/**
 * 原始 transcript 入口（P2）。
 *
 * 与 [Open] 的分工：[Open] 回到那条终端（进程还在时），这条回到 CLI 自己记的会话文件
 * （进程没了也还在）。两者是不同域的两件事，所以两个图标。
 */
describe('WorkItemRunsSection — 原始 transcript', () => {
  function mountWithTranscript(
    onOpenTranscript: (target: TranscriptTarget) => void,
    nativeSessionId: string | null = 'native-1',
  ) {
    api.listWorkItemRuns.mockResolvedValue([run()]);
    useEditorStore.getState().addTab({
      id: 'tab_1',
      scope: { kind: 'workspace', session: activeWorkspaceSession(PROJECT_ID as ProjectId) },
      title: 'OpenCode',
      data: { kind: 'terminal', agentId: 'opencode', ptySessionId: 'pty_1' },
    });
    useLiveSessionsStore
      .getState()
      .apply({ version: 1, sessions: [liveSession('running', nativeSessionId)] });
    render(
      <WorkItemRunsSection
        item={item()}
        projectId={PROJECT_ID}
        showToast={vi.fn()}
        onOpenTranscript={onOpenTranscript}
      />,
    );
  }

  it('点 [Open transcript] 交出三段身份（含会话自己的单元地址）', async () => {
    const onOpenTranscript = vi.fn();
    mountWithTranscript(onOpenTranscript);

    await act(async () => {
      await flushMicrotasks();
    });
    const button = screen.getByRole('button', { name: 'Open transcript' });
    await act(async () => {
      await flushMicrotasks();
    });
    expect(button).toBeEnabled();
    await userEvent.click(button);

    expect(onOpenTranscript).toHaveBeenCalledWith({
      agentId: 'opencode',
      nativeSessionId: 'native-1',
      workspaceKey: SPACE,
    });
  });

  it('CLI 还没上报 nativeSessionId：置灰，并指出「去设置里开 hook」这条出路', async () => {
    mountWithTranscript(vi.fn(), null);

    await act(async () => {
      await flushMicrotasks();
    });
    const button = screen.getByRole('button', { name: 'Open transcript' });
    expect(button).toBeDisabled();
    // 文案必须区分「还没上报」与「查过了没有」——后者会让人以为这条执行什么都没留下，
    // 而真相是「打开一个开关就能看」（hook 主开关默认关，见 notification/types.rs）。
    expect(button).toHaveAttribute(
      'title',
      expect.stringContaining('turn on agent CLI hooks in Settings → Agents'),
    );
  });

  it('未注入 onOpenTranscript（独立渲染）：按钮置灰并说明', async () => {
    api.listWorkItemRuns.mockResolvedValue([run()]);
    useEditorStore.getState().addTab({
      id: 'tab_1',
      scope: { kind: 'workspace', session: activeWorkspaceSession(PROJECT_ID as ProjectId) },
      title: 'OpenCode',
      data: { kind: 'terminal', agentId: 'opencode', ptySessionId: 'pty_1' },
    });
    useLiveSessionsStore.getState().apply({ version: 1, sessions: [liveSession('running')] });
    render(<WorkItemRunsSection item={item()} projectId={PROJECT_ID} showToast={vi.fn()} />);

    await act(async () => {
      await flushMicrotasks();
    });
    const button = screen.getByRole('button', { name: 'Open transcript' });
    expect(button).toBeDisabled();
    expect(button).toHaveAttribute('title', expect.stringContaining('not available here'));
  });
});
