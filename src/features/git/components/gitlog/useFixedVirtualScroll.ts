import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { useMeasure } from '@/shared/hooks';

import { computeRowOffsets, getVirtualWindow } from './virtualScroll';

export interface UseFixedVirtualScrollOptions {
  rowCount: number;
  rowHeight: number;
  overscan?: number;
  hasMore?: boolean;
  loadingMore?: boolean;
  onLoadMore?: () => void;
}

/**
 * 固定行高虚拟滚动 + 无限滚动哨兵（单行紧凑列表用）。
 *
 * 与 `useVirtualScroll`（History 内联展开版）共用 `virtualScroll.ts` 的纯函数窗口计算；
 * 这里不做展开行偏移，只按固定行高切窗口。
 */
export function useFixedVirtualScroll({
  rowCount,
  rowHeight,
  overscan,
  hasMore = false,
  loadingMore = false,
  onLoadMore,
}: UseFixedVirtualScrollOptions) {
  const [scrollTop, setScrollTop] = useState(0);
  const { containerRef, node, height: viewportHeight } = useMeasure();
  const sentinelRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!sentinelRef.current || !hasMore || loadingMore || !onLoadMore) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting) onLoadMore();
      },
      { threshold: 0.1 },
    );
    observer.observe(sentinelRef.current);
    return () => observer.disconnect();
  }, [hasMore, loadingMore, onLoadMore]);

  const handleScroll = useCallback(() => {
    if (!node) return;
    setScrollTop(node.scrollTop);
  }, [node]);

  const rowOffsets = useMemo(
    () => computeRowOffsets(rowCount, -1, 0, rowHeight),
    [rowCount, rowHeight],
  );

  const { startIndex, endIndex, offsetY } = useMemo(
    () =>
      overscan === undefined
        ? getVirtualWindow(rowOffsets, scrollTop, viewportHeight)
        : getVirtualWindow(rowOffsets, scrollTop, viewportHeight, overscan),
    [rowOffsets, scrollTop, viewportHeight, overscan],
  );

  const totalHeight = rowOffsets[rowCount] ?? 0;

  return {
    containerRef,
    node,
    sentinelRef,
    handleScroll,
    startIndex,
    endIndex,
    offsetY,
    totalHeight,
  };
}
