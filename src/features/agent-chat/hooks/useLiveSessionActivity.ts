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
 * 这里读的是后端注册表的事实（`SessionView.state`），不是本地镜像。
 *
 * # 为什么只做「正向恢复 + 终止清理」
 *
 * 快照的 `ready` / `unverified` 不代表当前前端这一轮已结束：发送刚置起
 * `streaming=true` 时，快照可能还停在旧的空闲 / 未知态（注册与回合信号有时间差）。
 * 若用它们反向写 `setStreaming(false)`，WorkingIndicator 会在回合刚开始时被清掉。
 * 正常完成由同 sid 的 `turn_end` / `session_done` / `error` 事件结算，Stop 由显式
 * 动作清 —— 这里只允许：
 * - `running` / `awaitingApproval` → `true`（重挂载恢复 / 外部推进）；
 * - `failed` / `stopped`（终止态）→ `false`；
 * - `ready` / `unverified` → no-op。
 *
 * # 为什么要有绑定守卫
 *
 * 绑定切换的瞬间 `data.sessionId` 可能还是旧值（或异步快照迟到）。只接受
 * `sessionIdRef.current === sessionId` 的快照，避免旧会话的状态改写新会话指示
 * （2026-12-18 事故：静默会话快照清掉真实会话的 running）。
 */
export function useLiveSessionActivity(params: {
  /** 本 tab 的 chat 会话 id（tab data 的 `sessionId`）。 */
  sessionId: string | undefined;
  /** 当前绑定的会话身份（唯一写入方的 ref）；不匹配的迟到快照忽略。 */
  sessionIdRef: React.MutableRefObject<string | undefined>;
  /** 流式指示的写入方（所有权在消息流 hook）。 */
  setStreaming: (streaming: boolean) => void;
}): void {
  const { sessionId, sessionIdRef, setStreaming } = params;

  // 原始值（`SessionState | null`）而不是 SessionView：见上方 docstring。
  const state: SessionState | null = useLiveSessionsStore((s) => {
    if (!sessionId) return null;
    const hit = s.sessions.find((it) => it.kind === 'chat' && it.sessionId === sessionId);
    return hit?.state ?? null;
  });

  useEffect(() => {
    if (!sessionId || !state) return;
    if (sessionIdRef.current !== sessionId) return;
    if (state === 'running' || state === 'awaitingApproval') {
      setStreaming(true);
      return;
    }
    if (state === 'failed' || state === 'stopped') setStreaming(false);
  }, [sessionId, state, sessionIdRef, setStreaming]);
}
