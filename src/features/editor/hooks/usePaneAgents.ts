import { useCallback, useEffect, useMemo, useState } from 'react';

import { checkAgentsInstalled } from '@/features/agent/api/agentApi';
import { tabSession } from '@/shared/selectors/liveSessionSelectors';
import { useLiveSessionsStore } from '@/shared/store/liveSessionsStore';
import type { AgentConfig, Tab } from '@/shared/types';
import { reportFrontendError } from '@/shared/utils/errorReporting';
import type { ProjectId } from '@/shared/utils/workspaceRef';

import { renderEditorTabLeading } from '../components/TabItemLeading';

interface UsePaneAgentsParams {
  agents: AgentConfig[];
  hiddenAgentIds: string[];
  projectIdForCheck: ProjectId | null;
  onAgentClick: (agent: AgentConfig) => void;
  showToast: (message: string, type?: 'info' | 'error') => void;
}

/**
 * Agent 安装状态检查、可点击过滤与点击处理。
 */
export function usePaneAgents({
  agents,
  hiddenAgentIds,
  projectIdForCheck,
  onAgentClick,
  showToast,
}: UsePaneAgentsParams) {
  const [installedMap, setInstalledMap] = useState<Map<string, boolean>>(new Map());

  useEffect(() => {
    if (agents.length === 0) return;
    const agentIds = agents.map((a) => a.id);
    checkAgentsInstalled(agentIds, projectIdForCheck)
      .then((result) => setInstalledMap(new Map(Object.entries(result))))
      .catch((err) => reportFrontendError('editor.checkAgentsInstalled', err));
  }, [agents, projectIdForCheck]);

  const handleAgentClick = useCallback(
    (agent: AgentConfig) => {
      const installed = installedMap.size === 0 || (installedMap.get(agent.id) ?? true);
      if (!installed) {
        showToast(`${agent.name} (${agent.command}) is not installed`, 'error');
        return;
      }
      if (!agent.enabled) return;
      onAgentClick(agent);
    },
    [installedMap, onAgentClick, showToast],
  );

  const enabledAgents = useMemo(
    () => agents.filter((a) => a.enabled && !hiddenAgentIds.includes(a.id)),
    [agents, hiddenAgentIds],
  );

  const installedEnabledAgents = useMemo(
    () => enabledAgents.filter((a) => installedMap.size === 0 || (installedMap.get(a.id) ?? true)),
    [enabledAgents, installedMap],
  );

  /** Tab leading 渲染回调（依赖 agent 品牌图标与 live-session 状态，同域内聚）。
   *
   * 传的是**全量** `agents`，不是 `installedEnabledAgents`：图标回答「这条终端是哪个 agent」，
   * 而不是「现在能不能启动它」。禁用 / 未安装的 agent 仍可能有活着的 tab（用户手敲命令启动的、
   * 或禁用前建的），而侧栏用的也是全量表 —— 两处必须同源（用户实测 2026-12-03：侧栏换了
   * 图标、tab 没换）。启动准入的过滤仍归 Action Menu（它消费 `installedEnabledAgents`）。 */
  const sessions = useLiveSessionsStore((s) => s.sessions);
  const renderTabLeading = useCallback(
    (tab: Tab) => renderEditorTabLeading(tab, agents, tabSession(tab, sessions)),
    [agents, sessions],
  );

  return {
    installedMap,
    handleAgentClick,
    enabledAgents,
    installedEnabledAgents,
    renderTabLeading,
  };
}
