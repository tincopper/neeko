import { useCallback, useEffect } from 'react';

import { setProjectAgents } from '@/features/agent/api/agentApi';
import { useEditorStore } from '@/shared/store/editorStore';
import { useProjectStore } from '@/shared/store/projectStore';
import type { Project } from '@/shared/types';
import type { ProjectId } from '@/shared/utils/workspaceRef';

import { useChatAgents } from './useChatAgents';

/**
 * 聊天 Agent 选择：解析默认值 + 记下用户选择。
 *
 * 优先级（`useChatAgents` 内实现）：tab 显式 agentId → 项目首选 → 全局首项。
 * 用户在本 tab 切 Agent 时把选择写回项目（`selected_agents`），后续新建聊天直接沿用，
 * 不再每次从全局首项重新选（tomgs-go 曾因此默认预开 opencode 空会话）。
 */
export function useChatAgentSelection(params: {
  agentId: string | undefined;
  tabKey: string;
  tabId: string;
  projectId: ProjectId;
}) {
  const { agentId, tabKey, tabId, projectId } = params;
  const preferredAgentId = useProjectStore(
    (state) => state.projects.find((p) => p.id === projectId)?.selected_agents?.[0],
  );
  const { chatAgents, selectedAgent } = useChatAgents(agentId, preferredAgentId);

  // 把解析出的默认 Agent 固化到 tab：后续项目首选变化不会让这条已有 tab 换 Agent。
  useEffect(() => {
    if (agentId || !selectedAgent.id) return;
    useEditorStore.getState().updateTab(tabKey, tabId, { agentId: selectedAgent.id });
  }, [agentId, selectedAgent.id, tabKey, tabId]);

  const selectAgent = useCallback(
    (nextAgentId: string) => {
      useEditorStore.getState().updateTab(tabKey, tabId, { agentId: nextAgentId });
      useProjectStore.setState((state) => {
        const withAgent = (project: Project): Project =>
          project.id === projectId ? { ...project, selected_agents: [nextAgentId] } : project;
        return {
          projects: state.projects.map(withAgent),
          activeProject: state.activeProject ? withAgent(state.activeProject) : null,
        };
      });
      setProjectAgents(projectId, [nextAgentId]).catch((err) => {
        console.error('[agent-chat] Failed to remember agent selection:', err);
      });
    },
    [projectId, tabId, tabKey],
  );

  return { chatAgents, selectedAgent, selectAgent };
}
