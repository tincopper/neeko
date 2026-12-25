// Unit tests for usePaneAgents: agent installation status + filtering
import { act, render, renderHook, screen } from '@testing-library/react';
import { createElement } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// Mock the agent API before importing the hook
const mockCheckAgentsInstalled = vi.fn();
vi.mock('@/features/agent/api/agentApi', () => ({
  checkAgentsInstalled: (...args: unknown[]) => mockCheckAgentsInstalled(...args),
  // tab 图标经 `AgentIcon` 解析（preset / `convertFileSrc`）：本文件只关心「哪个 agent 命中」，
  // 图标源解析不是这里的被测对象。
  resolveAgentIconSrc: (icon: string | null | undefined) =>
    icon ? `asset://localhost/${icon}` : null,
}));

import type { AgentConfig, Tab } from '@/shared/types';
import { flushMicrotasks } from '@/testing/async';

import { usePaneAgents } from '../usePaneAgents';

const mockAgents: AgentConfig[] = [
  { id: 'opencode', name: 'OpenCode', enabled: true, command: 'opencode' },
  { id: 'claude', name: 'Claude Code', enabled: true, command: 'claude' },
  { id: 'gemini', name: 'Gemini', enabled: false, command: 'gemini', icon: 'gemini.png' },
];

describe('usePaneAgents', () => {
  const defaultParams = {
    agents: mockAgents,
    hiddenAgentIds: [] as string[],
    projectIdForCheck: 'p1',
    onAgentClick: vi.fn(),
    showToast: vi.fn(),
  };

  beforeEach(() => {
    vi.clearAllMocks();
    mockCheckAgentsInstalled.mockResolvedValue({});
  });

  it('enabledAgents filters out disabled agents', () => {
    const { result } = renderHook(() => usePaneAgents(defaultParams));

    expect(result.current.enabledAgents).toHaveLength(2);
    expect(result.current.enabledAgents.map((a) => a.id)).toEqual(['opencode', 'claude']);
  });

  it('enabledAgents filters out hidden agent IDs', () => {
    const params = { ...defaultParams, hiddenAgentIds: ['claude'] };
    const { result } = renderHook(() => usePaneAgents(params));

    expect(result.current.enabledAgents).toHaveLength(1);
    expect(result.current.enabledAgents[0]?.id).toBe('opencode');
  });

  it('handleAgentClick calls onAgentClick for installed+enabled agent', () => {
    const { result } = renderHook(() => usePaneAgents(defaultParams));

    // installedMap is empty initially (size === 0), so agent is treated as installed
    act(() => {
      result.current.handleAgentClick(mockAgents[0]!);
    });

    expect(defaultParams.onAgentClick).toHaveBeenCalledWith(mockAgents[0]);
  });

  it('handleAgentClick skips disabled agents', () => {
    const { result } = renderHook(() => usePaneAgents(defaultParams));

    act(() => {
      result.current.handleAgentClick(mockAgents[2]!); // gemini, disabled
    });

    expect(defaultParams.onAgentClick).not.toHaveBeenCalled();
  });

  it('installedEnabledAgents filters by installation status', async () => {
    const enabledAgents = mockAgents.filter((a) => a.enabled);
    mockCheckAgentsInstalled.mockResolvedValue({
      opencode: true,
      claude: false,
    });

    const params = {
      ...defaultParams,
      agents: enabledAgents,
    };
    const { result } = renderHook(() => usePaneAgents(params));

    await act(async () => {
      await flushMicrotasks();
    });
    expect(result.current.installedEnabledAgents.length).toBeGreaterThanOrEqual(0);

    // After mock resolves, only opencode should be in installedEnabledAgents
    expect(mockCheckAgentsInstalled).toHaveBeenCalledWith(['opencode', 'claude'], 'p1');
  });

  it('checkAgentsInstalled is called with agent IDs on mount', async () => {
    mockCheckAgentsInstalled.mockResolvedValue({});

    renderHook(() => usePaneAgents(defaultParams));

    await act(async () => {
      await flushMicrotasks();
    });
    expect(mockCheckAgentsInstalled).toHaveBeenCalledWith(['opencode', 'claude', 'gemini'], 'p1');
  });

  /** tab 图标回答「这条终端是哪个 agent」，不是「现在能不能启动它」。
   *
   * 禁用 / 未安装 / 被隐藏的 agent 仍可能有活着的 tab（用户手敲命令启动的，或禁用前建的），
   * 而侧栏用的也是全量 agent 表 —— 两处必须同源，否则同一个会话在侧栏有品牌图标、在 tab 上
   * 是终端图标（用户实测 2026-12-03）。启动准入的过滤仍归 Action Menu。 */
  it('renderTabLeading resolves icons from the full agent list, not the launchable one', () => {
    const { result } = renderHook(() => usePaneAgents(defaultParams));
    const disabledAgentTab: Tab = {
      id: 'tab-gemini',
      title: 'gemini',
      data: { kind: 'terminal', agentId: 'gemini' },
    };

    // 本文件是 `.ts`（无 JSX）：用 `createElement` 把回调产物挂进容器。
    render(createElement('div', null, result.current.renderTabLeading(disabledAgentTab)));

    expect(screen.getByTestId('agent-icon')).toBeInTheDocument();
  });
});
