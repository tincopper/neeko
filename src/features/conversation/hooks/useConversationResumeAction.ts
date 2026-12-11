import { useCallback } from 'react';

import type { ConversationMeta } from '../types';

/**
 * History 行的「Resume（CLI 续写）」动作：选中该行 → 起终端 → 提示 → 延迟刷新列表。
 *
 * 抽出来的理由有两条：
 * - `ConversationPanel` 已到 ratchet 线，这个动作与列表渲染无关（纯编排）；
 * - 「选中态跟着发起动作的那一行」是三个入口（整行查看 / Resume / Open in Agent Chat）
 *   的共同契约，集中在一处才不会漏掉其中一个（2026-12 反馈：行内入口点了不亮）。
 */
export function useConversationResumeAction(args: {
  isResuming: boolean;
  showToast: (message: string, type?: 'info' | 'error') => void;
  onResumeConversation: (meta: ConversationMeta) => Promise<void>;
  forceRefresh: () => Promise<void>;
  /** 把 `activeId` 指向发起动作的行。 */
  onSelect: (id: string) => void;
}): (meta: ConversationMeta) => Promise<void> {
  const { isResuming, showToast, onResumeConversation, forceRefresh, onSelect } = args;

  return useCallback(
    async (meta: ConversationMeta) => {
      if (isResuming) return;
      onSelect(meta.id);
      try {
        showToast(`Starting ${meta.agentId}...`, 'info');
        await onResumeConversation(meta);
        showToast('Resuming conversation...', 'info');
        // 延迟刷新，等 Agent 更新完 session 文件
        setTimeout(() => {
          void forceRefresh();
        }, 2000);
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Failed to resume conversation';
        showToast(msg, 'error');
      }
    },
    [forceRefresh, isResuming, onResumeConversation, onSelect, showToast],
  );
}
