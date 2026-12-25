import { render, screen, fireEvent, act } from '@testing-library/react';
import { describe, it, expect, beforeEach, vi } from 'vitest';

import { useNotificationStore } from '@/shared/store/notificationStore';
import { useProjectStore } from '@/shared/store/projectStore';
import { flushMicrotasks } from '@/testing/async';
import { invoke } from '@/testing/tauriCore';

import { createManagedSkill, createProject, createTagGroup } from '../../../../testing/factories';
import { useSkillStore, initialSkillState } from '../../store';
import SkillsPanel from '../SkillsPanel';

const mockInvoke = vi.mocked(invoke);
const mockGetAllProjectSkillCounts = vi.hoisted(() => vi.fn());
const mockGetAllProjectTagGroupCounts = vi.hoisted(() => vi.fn());

const mockAgentData = [
  {
    agent_id: 'opencode',
    agent_name: 'OpenCode',
    agent_icon: null,
    agent_enabled: true,
    skills: [createManagedSkill({ id: 's1', name: 'git-helper' })],
  },
];

beforeEach(() => {
  useSkillStore.setState(initialSkillState);
  useProjectStore.setState({ projects: [], activeProjectId: null, activeProject: null });
  useNotificationStore.setState({ notifications: [], unreadCount: 0 });
  mockInvoke.mockReset();
  mockInvoke.mockResolvedValue(mockAgentData);
  mockGetAllProjectSkillCounts.mockReset();
  mockGetAllProjectSkillCounts.mockResolvedValue([]);
  mockGetAllProjectTagGroupCounts.mockReset();
  mockGetAllProjectTagGroupCounts.mockResolvedValue([]);
});

vi.mock('@/features/skill/api/skillApi', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../api/skillApi')>();
  return {
    ...actual,
    getAgentSkills: () => mockInvoke('get_agent_skills_cmd').then(() => mockAgentData),
    getAllProjectSkillCounts: () => mockGetAllProjectSkillCounts(),
    getAllProjectTagGroupCounts: () => mockGetAllProjectTagGroupCounts(),
  };
});

describe('SkillsPanel — 导航', () => {
  it('渲染两个视图切换按钮', async () => {
    render(<SkillsPanel />);
    // 等待 mount 后异步加载完成（同时 flush 其 setState）
    await act(async () => {
      await flushMicrotasks();
    });
    expect(screen.getByText('Installed')).toBeInTheDocument();
    expect(screen.getByText('Marketplace')).toBeInTheDocument();
  });

  it('点击 Marketplace 切换 activeSkillView', async () => {
    useSkillStore.setState({ activeSkillView: 'local' });
    render(<SkillsPanel />);
    await act(async () => {
      await flushMicrotasks();
    });
    expect(screen.getByText('Marketplace')).toBeInTheDocument();
    fireEvent.click(screen.getByText('Marketplace'));
    expect(useSkillStore.getState().activeSkillView).toBe('marketplace');
  });

  it('点击 Installed 切换 activeSkillView 并清除 tag', async () => {
    useSkillStore.setState({
      activeSkillView: 'marketplace',
      activeTagGroupIds: ['tg1'],
    });
    render(<SkillsPanel />);
    await act(async () => {
      await flushMicrotasks();
    });
    expect(screen.getByText('Installed')).toBeInTheDocument();
    fireEvent.click(screen.getByText('Installed'));
    expect(useSkillStore.getState().activeTagGroupIds).toEqual([]);
  });

  it('skills 数量显示在 Installed 旁边', async () => {
    useSkillStore.setState({
      skills: [createManagedSkill({ id: 's1' }), createManagedSkill({ id: 's2' })],
    });
    render(<SkillsPanel />);
    await act(async () => {
      await flushMicrotasks();
    });
    expect(screen.getByText('2')).toBeInTheDocument();
  });

  it('点击 Agents 中的 agent 设置 activeAgentId 和 activeSkillView', async () => {
    render(<SkillsPanel />);
    // Agent 分组默认折叠：先点击标题展开
    await act(async () => {
      await flushMicrotasks();
    });
    fireEvent.click(screen.getByText('Agents'));
    await act(async () => {
      await flushMicrotasks();
    });
    const agentBtn = screen.getByText('OpenCode');
    fireEvent.click(agentBtn);
    expect(useSkillStore.getState().activeAgentId).toBe('opencode');
    expect(useSkillStore.getState().activeSkillView).toBe('agents');
  });

  it('侧栏选项互斥：选 agent 清除 tag；选 Library 清除 agent；选 project 清除两者', async () => {
    useSkillStore.setState({
      activeSkillView: 'local',
      activeTagGroupIds: ['tg1'],
      activeAgentId: null,
      tagGroups: [createTagGroup({ id: 'tg1', name: 'Frontend' })],
    });
    useProjectStore.setState({
      projects: [createProject({ id: 'proj-1', name: 'neeko' })],
      activeProjectId: null,
      activeProject: null,
    });

    render(<SkillsPanel />);

    // Agent 分组默认折叠：先点击标题展开
    await act(async () => {
      await flushMicrotasks();
    });
    fireEvent.click(screen.getByText('Agents'));

    // Tag → Agent: clears tag
    await act(async () => {
      await flushMicrotasks();
    });
    fireEvent.click(screen.getByText('OpenCode'));
    expect(useSkillStore.getState().activeSkillView).toBe('agents');
    expect(useSkillStore.getState().activeAgentId).toBe('opencode');
    expect(useSkillStore.getState().activeTagGroupIds).toEqual([]);

    // Agent → Installed: clears agent
    fireEvent.click(screen.getByText('Installed'));
    expect(useSkillStore.getState().activeSkillView).toBe('local');
    expect(useSkillStore.getState().activeAgentId).toBeNull();
    expect(useSkillStore.getState().activeTagGroupIds).toEqual([]);

    // Installed tag + project: project clears tag & agent
    fireEvent.click(screen.getByText('Frontend'));
    expect(useSkillStore.getState().activeTagGroupIds).toContain('tg1');
    // Projects 分组默认折叠：先点击标题展开
    fireEvent.click(screen.getByText('Projects'));
    fireEvent.click(screen.getByText('neeko'));
    expect(useSkillStore.getState().activeSkillView).toBe('project');
    expect(useSkillStore.getState().activeTagGroupIds).toEqual([]);
    expect(useSkillStore.getState().activeAgentId).toBeNull();
  });

  it('Projects 显示磁盘 skill 数与绑定 tag group 数双指标', async () => {
    useProjectStore.setState({
      projects: [createProject({ id: 'proj-1', name: 'neeko' })],
      activeProjectId: null,
      activeProject: null,
    });
    mockGetAllProjectSkillCounts.mockResolvedValue([{ project_id: 'proj-1', total_count: 2 }]);
    mockGetAllProjectTagGroupCounts.mockResolvedValue([{ project_id: 'proj-1', group_count: 3 }]);

    render(<SkillsPanel />);

    // Projects 分组默认折叠：先点击标题展开
    await act(async () => {
      await flushMicrotasks();
    });
    fireEvent.click(screen.getByText('Projects'));

    expect(screen.getByText('neeko')).toBeInTheDocument();
    await act(async () => {
      await flushMicrotasks();
    });
    expect(screen.getByTestId('project-skill-disk-count-proj-1')).toHaveTextContent('2');
    expect(screen.getByTestId('project-skill-group-count-proj-1')).toHaveTextContent('3g');
    expect(screen.getByTestId('project-skill-row-proj-1')).toHaveAttribute(
      'title',
      expect.stringMatching(/2 skills on disk · 3 tag groups bound/i),
    );
  });

  it('无绑定时组数显示 0g', async () => {
    useProjectStore.setState({
      projects: [createProject({ id: 'proj-1', name: 'neeko' })],
      activeProjectId: null,
      activeProject: null,
    });
    mockGetAllProjectSkillCounts.mockResolvedValue([{ project_id: 'proj-1', total_count: 0 }]);
    mockGetAllProjectTagGroupCounts.mockResolvedValue([]);

    render(<SkillsPanel />);

    // Projects 分组默认折叠：先点击标题展开
    await act(async () => {
      await flushMicrotasks();
    });
    fireEvent.click(screen.getByText('Projects'));

    await act(async () => {
      await flushMicrotasks();
    });
    expect(screen.getByTestId('project-skill-disk-count-proj-1')).toHaveTextContent('0');
    expect(screen.getByTestId('project-skill-group-count-proj-1')).toHaveTextContent('0g');
  });

  it('项目 skills 数量加载失败时通知用户并标记计数', async () => {
    useProjectStore.setState({
      projects: [createProject({ id: 'proj-1', name: 'neeko' })],
      activeProjectId: null,
      activeProject: null,
    });
    mockGetAllProjectSkillCounts.mockRejectedValue(new Error('scan failed'));

    render(<SkillsPanel />);

    // Projects 分组默认折叠：先点击标题展开
    await act(async () => {
      await flushMicrotasks();
    });
    fireEvent.click(screen.getByText('Projects'));

    await act(async () => {
      await flushMicrotasks();
    });
    expect(screen.getByTitle(/scan failed/i)).toHaveTextContent('!');
    expect(useNotificationStore.getState().notifications[0]?.message).toMatch(
      /Failed to load project skill counts/i,
    );
  });
});

describe('SkillsPanel — Tags', () => {
  it('渲染 Tags 区域', () => {
    render(<SkillsPanel />);
    expect(screen.getByText('Tags')).toBeInTheDocument();
  });

  it('tag groups 存在时渲染列表项', () => {
    useSkillStore.setState({
      tagGroups: [
        createTagGroup({ id: 'tg1', name: 'Frontend', skill_count: 3 }),
        createTagGroup({ id: 'tg2', name: 'Backend', skill_count: 1 }),
      ],
    });
    render(<SkillsPanel />);
    expect(screen.getByText('Frontend')).toBeInTheDocument();
    expect(screen.getByText('Backend')).toBeInTheDocument();
  });

  it('点击 tag 添加到 activeTagGroupIds', () => {
    useSkillStore.setState({
      tagGroups: [createTagGroup({ id: 'tg1', name: 'Frontend' })],
    });
    render(<SkillsPanel />);
    fireEvent.click(screen.getByText('Frontend'));
    expect(useSkillStore.getState().activeTagGroupIds).toContain('tg1');
    expect(useSkillStore.getState().activeSkillView).toBe('local');
  });

  it('再次点击已选中的 tag 取消选中', () => {
    useSkillStore.setState({
      activeTagGroupIds: ['tg1'],
      tagGroups: [createTagGroup({ id: 'tg1', name: 'Frontend' })],
    });
    render(<SkillsPanel />);
    fireEvent.click(screen.getByText('Frontend'));
    expect(useSkillStore.getState().activeTagGroupIds).toEqual([]);
  });

  it('可点击 + 打开创建 tag 输入框', () => {
    render(<SkillsPanel />);
    fireEvent.click(screen.getByTitle('New tag group'));
    expect(screen.getByPlaceholderText(/Backend/i)).toBeInTheDocument();
  });

  it('显示 New Tag 入口', () => {
    useSkillStore.setState({ tagGroups: [] });
    render(<SkillsPanel />);
    expect(screen.getByText('New Tag')).toBeInTheDocument();
  });

  it('有 skill 的 tag 删除走智能确认（技能侧文案含成员数）', () => {
    useSkillStore.setState({
      tagGroups: [createTagGroup({ id: 'tg1', name: 'Frontend', skill_count: 3 })],
    });
    render(<SkillsPanel />);

    fireEvent.click(screen.getByTitle('Delete tag'));

    expect(screen.getByText('Delete tag with skills?')).toBeInTheDocument();
    expect(screen.getByText(/3 skills/)).toBeInTheDocument();
  });
});
