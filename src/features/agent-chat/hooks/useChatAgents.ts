import { useMemo } from 'react';

import { useAgentStore } from '@/shared/store/agentStore';
import { isChatEnabled, type AgentConfig } from '@/shared/types/agent';

/**
 * 可对话 agent 列表 + 当前选中项的派生视图。
 *
 * # 为什么抽出来
 *
 * 这两件事都是**只读派生**：拉一次列表，再按 `agentId` 投影出展示用的三元组。
 * 它们与消息流、审批、附件无关，留在 `useAgentChat` 里只是让那个文件更长。
 *
 * # 为什么不再 fallback 到 `mockAgent`
 *
 * 旧实现把「还没有数据」伪装成「当前是 mockAgent」：`agentId` 未落定时硬编码
 * 返回 `AGENT_IDS.mockAgent`，于是首帧总是显示 mock 的名字与图标 —— 与用户实际
 * 选的 agent 无关。
 *
 * 正确语义是**未知**：列表加载出来之前没有「当前 agent」这回事。现在的顺序是
 *
 * 1. `agentId` 命中列表 → 用它的真实数据；
 * 2. 未指定或失效 → 项目首选 Agent（`preferredAgentId`，命中且可聊天时）；
 * 3. 再否则 → 取**列表首项**（后端给的就是默认顺序）；
 * 4. 列表还没到 → 空壳（渲染方显示占位图标）。
 *
 * 硬编码一个真实存在的 agent 名字比显示「未知」更糟：它会让用户以为选中了
 * mockAgent，而实际会话用的是别的。
 */
export interface SelectedChatAgent {
  id: string;
  name: string;
  icon?: string | null;
}

export interface ChatAgentsState {
  /** 全部可对话 agent。 */
  chatAgents: AgentConfig[];
  /** 当前选中的展示三元组（id / name / icon）。 */
  selectedAgent: SelectedChatAgent;
}

function toSelectedAgent(agent: AgentConfig): SelectedChatAgent {
  return { id: agent.id, name: agent.name, icon: agent.icon };
}

/**
 * 解析当前选中的 Agent（纯函数，优先级：tab 显式 → 项目首选 → 全局首项）。
 *
 * 列表未加载时返回空壳（`id = agentId ?? ''`），不硬编码某个真实 agent。
 */
export function resolveSelectedChatAgent(
  chatAgents: AgentConfig[],
  agentId: string | undefined,
  preferredAgentId?: string | null,
): SelectedChatAgent {
  const findById = (id: string | null | undefined) =>
    id ? chatAgents.find((agent) => agent.id === id) : undefined;
  const selected = findById(agentId) ?? findById(preferredAgentId) ?? chatAgents[0];
  return selected
    ? toSelectedAgent(selected)
    : { id: agentId ?? '', name: agentId ?? '', icon: null };
}

export function useChatAgents(
  agentId: string | undefined,
  preferredAgentId?: string | null,
): ChatAgentsState {
  // 从 **agentStore** 派生，而不是自己 `listChatAgents()` 一次。
  //
  // 曾经是「空依赖 useEffect + 独立 useState」：只在挂载时拉一次，于是
  // 用户在设置里关掉某个 agent 的 chat 后保存，这个列表仍是旧的 ——
  // 选中那一项才由 `adapter_for` 报错，而它看起来完全正常。
  // 现在 `saveAgent()` 的 refresh 直接反映到这里。
  const all = useAgentStore((s) => s.agents);
  const chatAgents = useMemo(() => (all ?? []).filter(isChatEnabled), [all]);
  const selectedAgent = useMemo(
    () => resolveSelectedChatAgent(chatAgents, agentId, preferredAgentId),
    [chatAgents, agentId, preferredAgentId],
  );

  return { chatAgents, selectedAgent };
}
