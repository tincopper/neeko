import { useCallback, useRef } from 'react';

import type { AgentChatQueuedPrompt } from '@/shared/types/tab';

/**
 * 队列「在途 prompt」的归属与失败恢复。
 *
 * 发送 RPC 在供应商错误到达之前就已返回，因此当前队列项必须保留到回合结算：流式错误
 * 把这份快照放回 failed 队首，Retry 保留原内容并使用用户此刻选中的模型。
 */
export function useQueueFailure(params: {
  fail: (item: AgentChatQueuedPrompt, reason: string) => void;
  pauseAll: () => void;
  /** 清空协调器的在途标记（busy / streaming），由调用方拥有。 */
  resetInFlight: () => void;
  retryItem: (id: string, modelId: string | undefined) => boolean;
  modelId: string | undefined;
}) {
  const { fail, pauseAll, resetInFlight, retryItem, modelId } = params;
  const activePromptRef = useRef<AgentChatQueuedPrompt | null>(null);

  const begin = useCallback((item: AgentChatQueuedPrompt) => {
    activePromptRef.current = item;
  }, []);

  const clear = useCallback(() => {
    activePromptRef.current = null;
  }, []);

  const failActive = useCallback(
    (reason: string): boolean => {
      const active = activePromptRef.current;
      if (!active) return false;
      activePromptRef.current = null;
      fail(active, reason);
      return true;
    },
    [fail],
  );

  const onTurnFailed = useCallback(
    (reason: string) => {
      if (!failActive(reason)) return;
      resetInFlight();
      pauseAll();
    },
    [failActive, pauseAll, resetInFlight],
  );

  const retryFailed = useCallback((id: string) => retryItem(id, modelId), [modelId, retryItem]);

  return { begin, clear, failActive, onTurnFailed, retryFailed };
}
