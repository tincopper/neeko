import { useEffect, useRef } from 'react';

import { useAgentModels, type AgentModelsState } from '@/features/agent';
import { useEditorStore } from '@/shared/store/editorStore';
import type { AgentChatPendingPrompt } from '@/shared/types/tab';

import { getComposerEditor, insertIntoComposer } from '../components/composer/editorRegistry';
import { submitComposer, type ComposerSubmission } from '../components/composer/submitComposer';

/**
 * `AgentChatTabData.pendingPrompt` 的**唯一消费者**：编辑器 AI 动作经
 * `deliverChatPrompt` 落一条一次性 prompt，本 hook 在 composer 就绪后消费它。
 *
 * 消费条件（缺一不可）：
 * 1. `pendingPrompt` 存在；
 * 2. composer 编辑器已登记（未挂载 → 等挂载后重跑，**不丢弃**）；
 * 3. 模型选择已落定（见 [`isModelSelectionSettled`]）；
 * 4. 本次看到的 nonce 仍是 store 里的当前值（期间来了新投递 → 让新投递胜出）。
 *
 * 消费动作：插入文本 → `autoSend && !streaming` 才提交（streaming 中只预填，
 * 不丢弃、不排队）→ 按 nonce 幂等清空。
 */

export interface PendingPromptConsumption {
  tabKey: string;
  tabId: string;
  pending: AgentChatPendingPrompt | null;
  streaming: boolean;
  /** Tab data 里的目标模型（决定「模型是否已落定」）。 */
  modelId: string | undefined;
  selectedModelId: string | null;
  catalogKind: AgentModelsState['kind'];
  onSend: (submission: ComposerSubmission) => void;
}

/**
 * 模型选择是否已落定 —— 未落定时消费会让 `handleSend` 带上错误的 `modelId`。
 *
 * - 没有目标模型 → 落定（用 agent 默认模型）；
 * - 已选中目标模型 → 落定；
 * - 目录还在加载 → 未落定（`selectedModel` 可能仍是占位）；
 * - 其余（已加载完成 / 加载失败 / 不支持 / 会话内可选 / 无 agent）都视为落定：
 *   `useSelectedModelSync` 会在此刻把选择落到可用项，继续等待只会让投递永久悬挂。
 */
export function isModelSelectionSettled(params: {
  modelId: string | undefined;
  selectedModelId: string | null;
  catalogKind: AgentModelsState['kind'];
}): boolean {
  if (!params.modelId) return true;
  if (params.selectedModelId === params.modelId) return true;
  return params.catalogKind !== 'loading';
}

function pendingPromptOf(tabKey: string, tabId: string): AgentChatPendingPrompt | null {
  const tab = useEditorStore.getState().tabs[tabKey]?.tabs.find((t) => t.id === tabId);
  return tab?.data.kind === 'agent-chat' ? (tab.data.pendingPrompt ?? null) : null;
}

/**
 * 单次消费尝试（纯副作用边界；导出以便直接断言幂等语义）。
 *
 * @returns true = 本条投递已被消费；false = 条件未满足或 nonce 已过期。
 */
export function consumePendingPrompt(params: PendingPromptConsumption): boolean {
  const { tabKey, tabId, pending, streaming, modelId, selectedModelId, catalogKind, onSend } =
    params;
  if (!pending) return false;
  if (!isModelSelectionSettled({ modelId, selectedModelId, catalogKind })) return false;
  if (!getComposerEditor(tabKey, tabId)) return false;

  // 以 store 最新值为准：StrictMode 双挂载 / 期间的新投递都可能让本次看到的值过期。
  const latest = pendingPromptOf(tabKey, tabId);
  if (!latest || latest.nonce !== pending.nonce) return false;

  if (!insertIntoComposer(tabKey, tabId, pending.text)) return false;

  // 先清空再提交：提交会清空编辑器并触发草稿回写，pending 标记不应残留到下一帧。
  useEditorStore.getState().updateTab(tabKey, tabId, { pendingPrompt: undefined });

  if (pending.autoSend && !streaming) {
    const editor = getComposerEditor(tabKey, tabId);
    if (editor) submitComposer(editor, onSend);
  }
  return true;
}

export function usePendingPromptConsumer(params: {
  tabKey: string;
  tabId: string;
  pending: AgentChatPendingPrompt | null;
  streaming: boolean;
  /**
   * **落定后**的 agent id（`useChatAgents().selectedAgent.id`），不是 tab data 里的原始
   * `agentId`：新建 tab 的 `agentId` 可能为空、实际由列表首项落位，模型目录必须问
   * 真正会被 `handleSend` 使用的那个 agent（`state-management` §14 落定值规则）。
   */
  agentId: string;
  /** Tab data 里的目标模型（决定「模型是否已落定」）。 */
  modelId: string | undefined;
  selectedModelId: string | null;
  onSend: (submission: ComposerSubmission) => void;
}): void {
  const { tabKey, tabId, pending, streaming, agentId, modelId, selectedModelId, onSend } = params;
  const { state: catalogState } = useAgentModels(agentId);
  const catalogKind = catalogState.kind;

  // 回调走 ref：父级若传内联包装（每次渲染新引用），effect 不应因此反复运行。
  const onSendRef = useRef(onSend);
  useEffect(() => {
    onSendRef.current = onSend;
  }, [onSend]);

  useEffect(() => {
    consumePendingPrompt({
      tabKey,
      tabId,
      pending,
      streaming,
      modelId,
      selectedModelId,
      catalogKind,
      onSend: (submission) => onSendRef.current(submission),
    });
  }, [tabKey, tabId, pending, streaming, modelId, selectedModelId, catalogKind]);
}
