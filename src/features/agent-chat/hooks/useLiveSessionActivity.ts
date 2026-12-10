import { useEffect } from 'react';

import { useLiveSessionsStore } from '@/shared/store/liveSessionsStore';
import type { SessionState } from '@/shared/types/liveSessions';

/**
 * 用后端 live-sessions 快照恢复「这一轮还在跑」的指示。
 *
 * # 为什么需要它
 *
 * 视图卸载不再结束会话（关 tab 才取消），于是切走再切回来时 `streaming` 这个
 * 本地 boolean 已经归零 —— 而 agent 可能还在跑，界面却显示空闲。
 *
 * 这里读的是后端注册表的事实（`SessionView.state`），不是本地镜像：前端不记
 * 「我以为它在跑」，只问「它现在是 running 吗」。
 *
 * # 为什么 selector 只取原始值
 *
 * `sessions` 每次 `apply` 都是新数组，取 `SessionView` 对象会让消费组件在
 * **任何**会话变动时重渲；取 `state` 这个字符串后，只有「本会话的状态」变化
 * 才会触发。effect 因此只在 state 真正变化时写 `setStreaming` —— 否则每个
 * 无关事件都会把用户刚按的 Stop 后的状态又翻回来。
 */
export function useLiveSessionActivity(params: {
  /** 本 tab 的 chat 会话 id（tab data 的 `sessionId`）。 */
  sessionId: string | undefined;
  /** 流式指示的写入方（所有权在消息流 hook）。 */
  setStreaming: (streaming: boolean) => void;
}): void {
  const { sessionId, setStreaming } = params;

  // 原始值（`SessionState | null`）而不是 SessionView：见上方 docstring。
  const state: SessionState | null = useLiveSessionsStore((s) => {
    if (!sessionId) return null;
    const hit = s.sessions.find((it) => it.kind === 'chat' && it.sessionId === sessionId);
    return hit?.state ?? null;
  });

  useEffect(() => {
    if (!sessionId || !state) return;
    // 只有这两个状态代表「agent 还在干活」（与 `isBusySession` 同一判据）。
    setStreaming(state === 'running' || state === 'awaitingApproval');
  }, [sessionId, state, setStreaming]);
}
