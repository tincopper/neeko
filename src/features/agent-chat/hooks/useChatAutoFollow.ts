import { useCallback, useEffect, useRef } from 'react';
import type { RefObject } from 'react';

/**
 * 消息流的自动跟随滚动（从 `AgentChatTabView` 抽出，纯滚动关注点）。
 *
 * ## 跟随信号
 *
 * 只按「消息**条数**」跟随是不够的（2026-12-14 实测）：流式输出把文本**追加进同一条**
 * assistant 消息，`messages.length` 不变 ⇒ 内容一路变长、滚动条却纹丝不动，用户必须手动拖。
 * 因此信号取**渲染内容的总量**（`contentSignal`，由调用方给出「条数 + 各消息字符数」），
 * 条数增加与增量 token 到达都会推动它。
 *
 * ## 为什么是 rAF 合并
 *
 * delta 是高频的（每个 token 一批）。逐批 `scrollIntoView` 会与流式渲染抢主线程，
 * 且 `smooth` 行为在连续调用下互相打断、看起来像「没滚」。这里每个动画帧最多滚一次，
 * 且用**即时**滚动（`behavior: 'auto'`）：跟随流式内容时 `smooth` 永远追不上新内容。
 *
 * ## 用户接管
 *
 * 用户手动上滚（离开底部）后不再自动跟随 —— 否则读历史时会被不停拽回底部。
 * 判据是滚动容器的位置，不是「最近是否程序化滚动过」：那个时间窗只会让用户在窗口内
 * 的手动上滚被覆盖，且窗口过期后仍会拽回。
 */
export function useChatAutoFollow(
  contentSignal: number,
  streaming: boolean,
): {
  chatEndRef: RefObject<HTMLDivElement>;
  chatScrollRef: RefObject<HTMLDivElement>;
} {
  const chatEndRef = useRef<HTMLDivElement>(null);
  /// 滚动容器（.wa-chat）—— MessageList 虚拟器据此计算可见窗口
  const chatScrollRef = useRef<HTMLDivElement>(null);
  /// 上一次观察到的信号值 —— 只有真实增长才跟随（`null` = 还没观察过）
  const signalRef = useRef<number | null>(null);
  /// 本帧已排队的滚动（rAF 合并：一帧最多滚一次）
  const frameRef = useRef<number | null>(null);

  const scrollToBottom = useCallback(() => {
    const scroller = chatScrollRef.current;
    if (!scroller) {
      // 容器未挂载（首帧）：退回到 sentinel，语义相同。
      chatEndRef.current?.scrollIntoView({ block: 'end' });
      return;
    }
    scroller.scrollTop = scroller.scrollHeight;
  }, []);

  const scheduleScroll = useCallback(() => {
    if (frameRef.current !== null) return;
    frameRef.current = requestAnimationFrame(() => {
      frameRef.current = null;
      scrollToBottom();
    });
  }, [scrollToBottom]);

  /** 容器是否仍贴在底部（阈值吸收子像素/行高误差，避免「差 1px 就永久不跟随」）。 */
  const isAtBottom = useCallback((scroller: HTMLDivElement) => {
    const distance = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight;
    return distance <= 24;
  }, []);

  useEffect(() => {
    // 首次观察只记录基线：挂载瞬间容器还没量出真实高度，此时的「增长」不是内容增长。
    const previous = signalRef.current;
    signalRef.current = contentSignal;
    if (previous === null || contentSignal <= previous) return;

    const scroller = chatScrollRef.current;
    // 用户上滚读历史时不得拽回底部。容器未挂载（首帧）时按「贴底」处理。
    if (scroller && !isAtBottom(scroller)) return;
    scheduleScroll();
  }, [contentSignal, isAtBottom, scheduleScroll]);

  // 运行中指示器自身也在增高（时长/工具名变化），它不属于内容信号 —— 单独跟随一次，
  // 否则「只有 Working… 在动」的那几秒同样不会滚。
  useEffect(() => {
    if (!streaming) return;
    const scroller = chatScrollRef.current;
    if (scroller && !isAtBottom(scroller)) return;
    scheduleScroll();
  }, [streaming, isAtBottom, scheduleScroll]);

  // 卸载时取消未执行的帧回调（否则会在已销毁的容器上滚动）。
  useEffect(
    () => () => {
      if (frameRef.current !== null) {
        cancelAnimationFrame(frameRef.current);
        frameRef.current = null;
      }
    },
    [],
  );

  return { chatEndRef, chatScrollRef };
}
