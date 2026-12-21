import { useCallback, useEffect, useRef } from 'react';
import type { RefObject } from 'react';

/**
 * 消息流的自动跟随滚动（从 `AgentChatTabView` 抽出，纯滚动关注点）。
 *
 * ## 跟随信号（两路）
 *
 * ① `contentSignal`：渲染内容的总量（条数 + 各消息字符数）。只按「消息**条数**」跟随是
 * 不够的（2026-12-14 实测）：流式输出把文本**追加进同一条** assistant 消息，
 * `messages.length` 不变 ⇒ 内容一路变长、滚动条却纹丝不动。
 * ② 内容容器的 `ResizeObserver`：工具输出流式增长、卡片/指示器长高等「文本信号没变但
 * 布局长高」的情况同样要跟随。
 *
 * ## 为什么是 rAF 合并
 *
 * delta 是高频的（每个 token 一批）。逐批 `scrollIntoView` 会与流式渲染抢主线程，
 * 且 `smooth` 行为在连续调用下互相打断、看起来像「没滚」。这里每个动画帧最多滚一次，
 * 且用**即时**滚动（`behavior: 'auto'`）：跟随流式内容时 `smooth` 永远追不上新内容。
 *
 * ## 用户接管（贴底态由 scroll 事件维护）
 *
 * 用户手动上滚（离开底部）后不再自动跟随 —— 否则读历史时会被不停拽回底部。
 * 判据必须来自**用户的滚动行为**（scroll 事件上的位置），不能按「内容增长后的距离」推断：
 * 一次提交长过阈值（新消息气泡、大段文本、工具卡）时，容器在内容变长后才被测量，
 * 距离瞬间 > 阈值 ⇒ 被误判成「用户已离开底部」而永久停止跟随（2026-12 实测：
 * 发送提问后整段自动回复都不再跟随）。
 * 因此 `stickRef` 只在 scroll 事件里更新：贴底 → 跟随；离开底部 → 停；滚回底部 → 恢复。
 * 程序化滚到底后 scroll 事件回报贴底，跟随态自然保持为真。
 */
/** 贴底阈值（px）：吸收子像素/行高误差，避免「差 1px 就永久不跟随」。 */
const BOTTOM_THRESHOLD_PX = 24;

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
  /// 是否贴底跟随（由 scroll 事件维护，见文件头「用户接管」）
  const stickRef = useRef(true);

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
      // 帧内用户可能已上滚接管：以出帧时的跟随态为准
      if (!stickRef.current) return;
      scrollToBottom();
    });
  }, [scrollToBottom]);

  /** 容器是否贴在底部。 */
  const isAtBottom = useCallback((scroller: HTMLDivElement) => {
    const distance = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight;
    return distance <= BOTTOM_THRESHOLD_PX;
  }, []);

  // 挂载：按当前位置初始化跟随态，并监听滚动以识别「用户接管 / 回到贴底」。
  useEffect(() => {
    const scroller = chatScrollRef.current;
    if (!scroller) return;
    stickRef.current = isAtBottom(scroller);
    const handleScroll = () => {
      stickRef.current = isAtBottom(scroller);
    };
    scroller.addEventListener('scroll', handleScroll, { passive: true });
    return () => scroller.removeEventListener('scroll', handleScroll);
  }, [isAtBottom]);

  useEffect(() => {
    // 首次观察只记录基线：挂载瞬间容器还没量出真实高度，此时的「增长」不是内容增长。
    const previous = signalRef.current;
    signalRef.current = contentSignal;
    if (previous === null || contentSignal <= previous) return;
    if (!stickRef.current) return;
    scheduleScroll();
  }, [contentSignal, scheduleScroll]);

  // 内容容器的尺寸变化：文本信号覆盖不到的增长（工具输出 / 卡片 / 指示器）也跟随。
  useEffect(() => {
    const scroller = chatScrollRef.current;
    const content = scroller?.firstElementChild;
    if (!scroller || !content || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {
      if (!stickRef.current) return;
      scheduleScroll();
    });
    observer.observe(content);
    return () => observer.disconnect();
  }, [scheduleScroll]);

  // 运行中指示器自身也在增高（时长/工具名变化），它不属于内容信号 —— 单独跟随一次，
  // 否则「只有 Working… 在动」的那几秒同样不会滚。
  useEffect(() => {
    if (!streaming) return;
    if (!stickRef.current) return;
    scheduleScroll();
  }, [streaming, scheduleScroll]);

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
