import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useAgentStore } from '@/shared/store/agentStore';
import { useEditorStore } from '@/shared/store/editorStore';
import { useProjectStore } from '@/shared/store/projectStore';
import type { AgentConfig } from '@/shared/types/agent';
import type { ProjectId } from '@/shared/utils/workspaceRef';
import { WorkspaceSession } from '@/shared/utils/workspaceRef';
import { flushMicrotasks } from '@/testing/async';
import { createProject } from '@/testing/factories';

const { setProjectAgentsMock } = vi.hoisted(() => ({
  setProjectAgentsMock: vi.fn<(projectId: string, agentIds: string[]) => Promise<void>>(() =>
    Promise.resolve(),
  ),
}));

vi.mock('@/features/agent/api/agentApi', () => ({
  setProjectAgents: setProjectAgentsMock,
}));

import { useChatAgentSelection } from '../useChatAgentSelection';

const PROJECT_ID = 'p1' as ProjectId;
const SESSION = WorkspaceSession.of(PROJECT_ID, null);
const TAB_KEY = SESSION.key;
const TAB_ID = 't1';

const AGENTS: AgentConfig[] = [
  {
    id: 'opencode',
    name: 'OpenCode',
    command: 'opencode',
    args: [],
    env: {},
    enabled: true,
    chat: { args: ['serve'] },
  },
  {
    id: 'pi',
    name: 'Pi',
    command: 'pi',
    args: [],
    env: {},
    enabled: true,
    chat: { args: ['--mode', 'rpc'] },
  },
];

function tabAgentId(): string | undefined {
  const tab = useEditorStore.getState().tabs[TAB_KEY]?.tabs.find((t) => t.id === TAB_ID);
  return tab?.data.kind === 'agent-chat' ? tab.data.agentId : undefined;
}

function seed(selectedAgents: string[], tabAgentIdValue?: string) {
  useAgentStore.setState({ agents: AGENTS, loading: false });
  const project = createProject({ id: PROJECT_ID, selected_agents: selectedAgents });
  useProjectStore.setState({
    projects: [project],
    activeProject: project,
    activeProjectId: PROJECT_ID,
  });
  useEditorStore.setState({ tabs: {}, editorLayout: {} });
  useEditorStore.getState().addTab({
    id: TAB_ID,
    scope: { kind: 'workspace', session: SESSION },
    title: 'Agent Chat',
    data: { kind: 'agent-chat', agentId: tabAgentIdValue },
  });
}

beforeEach(() => {
  setProjectAgentsMock.mockClear();
});

describe('useChatAgentSelection', () => {
  it('新聊天默认用项目首选 Agent，而不是全局列表首项', async () => {
    seed(['pi']);
    const { result } = renderHook(() =>
      useChatAgentSelection({
        agentId: undefined,
        tabKey: TAB_KEY,
        tabId: TAB_ID,
        projectId: PROJECT_ID,
      }),
    );

    expect(result.current.selectedAgent.id).toBe('pi');
    await act(async () => {
      await flushMicrotasks();
    });
    expect(tabAgentId()).toBe('pi');
  });

  it('项目没有首选时回落到全局首项', () => {
    seed([]);
    const { result } = renderHook(() =>
      useChatAgentSelection({
        agentId: undefined,
        tabKey: TAB_KEY,
        tabId: TAB_ID,
        projectId: PROJECT_ID,
      }),
    );
    expect(result.current.selectedAgent.id).toBe('opencode');
  });

  it('用户切换 Agent 后写入项目首选，后续新聊天沿用', async () => {
    seed(['pi']);
    const { result } = renderHook(() =>
      useChatAgentSelection({
        agentId: undefined,
        tabKey: TAB_KEY,
        tabId: TAB_ID,
        projectId: PROJECT_ID,
      }),
    );
    await act(async () => {
      await flushMicrotasks();
    });
    expect(tabAgentId()).toBe('pi');

    act(() => result.current.selectAgent('opencode'));

    expect(tabAgentId()).toBe('opencode');
    expect(useProjectStore.getState().projects[0].selected_agents).toEqual(['opencode']);
    expect(useProjectStore.getState().activeProject?.selected_agents).toEqual(['opencode']);
    expect(setProjectAgentsMock).toHaveBeenCalledWith(PROJECT_ID, ['opencode']);
  });
});
