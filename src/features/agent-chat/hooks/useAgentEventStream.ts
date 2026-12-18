import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import { useEffect, useRef } from 'react';

import { AGENT_CHAT_EVENT } from '@/shared/events';
import type { SequencedEvent } from '@/shared/types/agentChat';
import { safeUnlisten } from '@/shared/utils/safeUnlisten';

/**
 * Agent Chat 事件通道的唯一订阅点（`AGENT_CHAT_EVENT`）。
 *
 * # 合帧归一
 *
 * Rust 侧 bridge 按 16ms 窗口聚合 emit 数组（一次事件 = 一次 evaluateJavaScript），
 * payload 可能为 `SequencedEvent[]` 或单条 `SequencedEvent`（错误/边界），这里统一
 * 归一为数组顺序应用（reducer 按 seq 幂等，顺序即正确时序）。
 *
 * # 过滤 / 暂存
 *
 * 会话 id 已落定 → 只应用属于当前绑定 sid 的事件（其它会话的事件直接丢弃）；
 * 尚未落定 → 交给 `bufferPending` 暂存，待 `bindSession` 赋值后一次性消费
 * （`SessionStart` 常常早于 `await openAgentChat` 返回到达）。
 */
export function useAgentEventStream(params: {
  sessionIdRef: React.MutableRefObject<string | undefined>;
  applyEvent: (ev: SequencedEvent) => void;
  bufferPending: (ev: SequencedEvent) => void;
}): void {
  const { sessionIdRef, applyEvent, bufferPending } = params;
  const unlistenRef = useRef<UnlistenFn | null>(null);

  useEffect(() => {
    let disposed = false;
    void (async () => {
      const unlisten = await listen<SequencedEvent[] | SequencedEvent>(
        AGENT_CHAT_EVENT,
        (event) => {
          const evs = Array.isArray(event.payload) ? event.payload : [event.payload];
          for (const seqEv of evs) {
            const sid = sessionIdRef.current;
            if (sid) {
              if (seqEv.session_id === sid) applyEvent(seqEv);
            } else {
              bufferPending(seqEv);
            }
          }
        },
      );
      if (disposed) {
        safeUnlisten(unlisten)();
      } else {
        unlistenRef.current = safeUnlisten(unlisten);
      }
    })();
    return () => {
      disposed = true;
      unlistenRef.current?.();
      unlistenRef.current = null;
    };
  }, [applyEvent, bufferPending, sessionIdRef]);
}
