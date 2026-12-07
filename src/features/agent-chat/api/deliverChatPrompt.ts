import { useEditorStore } from '@/shared/store/editorStore';
import type { AgentChatPendingPrompt } from '@/shared/types/tab';
import type { WorkspaceSession } from '@/shared/utils/workspaceRef';

/**
 * 把一次性 prompt 投给**某条已存在的** agent-chat tab —— 唯一入口。
 *
 * 为什么经 tab data 而不是直接往 composer 塞文本：`PaneContent` 只渲染激活 tab，
 * 未激活的 composer 根本没挂载（注册表里不存在）。投递先落 data 再激活 tab，
 * 消费发生在 composer 挂载之后（`usePendingPromptConsumer`）—— 新建 tab 与已有 tab
 * 由此走同一条路。
 */
export interface ChatPromptDelivery {
  text: string;
  /** true = 消费时立即提交；false = 只预填。 */
  autoSend: boolean;
}

/** 铸造一条投递身份（nonce 唯一，供消费侧幂等）。 */
export function mintPendingPrompt(prompt: ChatPromptDelivery): AgentChatPendingPrompt {
  return { text: prompt.text, autoSend: prompt.autoSend, nonce: crypto.randomUUID() };
}

/**
 * 写入 `pendingPrompt` 并激活目标 tab。
 *
 * @returns false = 目标不存在或不是 agent-chat（调用方据此显示内联错误，不静默）。
 */
export function deliverChatPrompt(
  session: WorkspaceSession,
  tabId: string,
  prompt: ChatPromptDelivery,
): boolean {
  const state = useEditorStore.getState();
  const tab = state.tabs[session.key]?.tabs.find((t) => t.id === tabId);
  if (!tab || tab.data.kind !== 'agent-chat') return false;

  state.updateTab(session.key, tabId, { pendingPrompt: mintPendingPrompt(prompt) });
  state.activateTab(session.key, tabId);
  return true;
}
