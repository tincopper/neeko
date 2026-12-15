import React, { useCallback, useLayoutEffect, useRef } from 'react';

import { useScrollbarCompensation } from '@/shared/hooks/useScrollbarCompensation';
import type { ViewVariant } from '@/shared/utils/editorViewState';

import { useScrollPortSnapshot, type ScrollPort } from '../hooks/useScrollPortSnapshot';

interface MarkdownScrollContainerProps {
  tabKey: string;
  tabId: string;
  content: string;
  children: React.ReactNode;
  /** editorViewState 快照 variant，默认 'markdown'（JSON 预览复用时传 'json'） */
  variant?: ViewVariant;
  /** 本 tab 是否活动（隐藏挂载的容器在变可见时补一次挂起的恢复）。 */
  active?: boolean;
}

/**
 * Markdown preview 滚动容器：在 tab 切换时保存/恢复 scrollTop。
 * 快照纪律（有布局才写 / 恢复完成前不写 / 未测量挂起）统一收口到 `useScrollPortSnapshot`；
 * 内容变化（content 改动）由 generation 触发重新 clamp 恢复。
 */
function MarkdownScrollContainer({
  tabKey,
  tabId,
  content,
  children,
  variant = 'markdown',
  active = true,
}: MarkdownScrollContainerProps) {
  const ref = useRef<HTMLDivElement | null>(null);
  // 经典滚动条只占右侧：实测自身占位并减右内边，让左右留白相等
  //（机制见 shared/utils/scrollbarCompensation.ts）
  useScrollbarCompensation(ref);

  const port = useCallback((): ScrollPort | null => {
    const el = ref.current;
    if (!el) return null;
    return {
      read: () => el.scrollTop,
      viewport: () => el.clientHeight,
      content: () => el.scrollHeight,
      write: (top) => {
        el.scrollTop = top;
      },
    };
  }, []);

  const { save } = useScrollPortSnapshot({
    tabKey,
    tabId,
    variant,
    active,
    generation: content,
    port,
  });

  const handleScroll = useCallback(() => {
    save();
  }, [save]);

  // 卸载兜底保存。用 layoutEffect：cleanup 在 React 摘除 DOM ref 之前执行，`port()` 仍能读到容器。
  useLayoutEffect(() => {
    return () => {
      save();
    };
  }, [save]);

  return (
    <div ref={ref} onScroll={handleScroll} className="h-full overflow-y-auto px-6 py-4">
      {children}
    </div>
  );
}

export default React.memo(MarkdownScrollContainer);
