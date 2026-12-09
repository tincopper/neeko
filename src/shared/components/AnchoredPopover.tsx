import { useLayoutEffect, useRef } from 'react';
import { createPortal } from 'react-dom';

import { observeContainerSize } from '@/shared/utils/containerObserver';
import { getFloatingPanelPosition } from '@/shared/utils/popoverPosition';

interface AnchoredPopoverProps {
  /** 触发器。 */
  anchorRef: React.RefObject<HTMLElement | null>;
  open: boolean;
  onClose: () => void;
  /** 背板的无障碍标签（各宿主语义不同：Close panel / Close branch panel）。 */
  closeLabel: string;
  /**
   * 水平对齐：面板左缘贴锚点左缘（默认），或右缘贴锚点右缘。
   * 右簇的浮层必须右对齐 —— 否则面板从按钮向左长，会把按钮本身盖住。
   */
  align?: 'left' | 'right';
  children: React.ReactNode;
}

/**
 * 锚定浮层宿主：**portal + 背板 + 定位**的唯一实现。
 *
 * 状态栏的上拉面板（分支 / 项目）与 Git 面板的下拉分支面板共用它 —— 三处此前各写一份
 * 「portal + 全屏背板 + 手算坐标」，其中 Git 面板那份是 `absolute top-[calc(100%+4px)]`：
 * 连夹紧都没有，窗口矮一点面板就有一半在视口外（2026-12-09 用户实测）。
 *
 * 定位规则收在 [`getFloatingPanelPosition`]（翻转 + 限高 + 水平夹紧）；本组件只负责测量：
 * 面板尺寸是内容相关的，只有 DOM 知道，所以测量必须在渲染之后、且要跟着「锚点动了」重测。
 *
 * 为什么是 `useLayoutEffect` + 直接写 style，而不是 `useState`：DOM 几何同步进 state 会触发
 * `react-hooks/set-state-in-effect`，且 layoutEffect 在首帧绘制前就位、无位置跳变。
 *
 * 刻意**不**用 `React.memo`：`children` 每次渲染都是新元素，memo 永远命中不了。
 */
export function AnchoredPopover({
  anchorRef,
  open,
  onClose,
  closeLabel,
  align = 'left',
  children,
}: AnchoredPopoverProps) {
  const panelRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    if (!open) return undefined;
    const anchor = anchorRef.current;
    if (!anchor) return undefined;

    const measure = () => {
      const panel = panelRef.current;
      if (!panel) return;
      // 先松开上一次的限高再量：否则量到的是「被裁过的」高度，判断「放不放得下」会偏小，
      // resize 时面板会在两侧之间来回跳。
      panel.style.maxHeight = '';
      const pos = getFloatingPanelPosition(anchor, {
        width: panel.offsetWidth,
        height: panel.offsetHeight,
        align,
      });
      panel.style.left = `${pos.left}px`;
      panel.style.maxHeight = `${pos.maxHeight}px`;
      if (pos.top === undefined) {
        panel.style.removeProperty('top');
        panel.style.bottom = `${pos.bottom ?? 0}px`;
      } else {
        panel.style.removeProperty('bottom');
        panel.style.top = `${pos.top}px`;
      }
    };

    measure();
    // 窗口 resize 会让锚点**移位**（尺寸不变），所以窗口监听不能省。
    window.addEventListener('resize', measure);
    // 锚点还会因布局变化移位（项目名变长、dock 分栏拖动）—— 那些不触发 window.resize。
    // 观察**锚点的父容器**：锚点自身尺寸往往不变，只有它的容器会变；面板是 portal 出去的，
    // 不会反过来改变父容器尺寸（否则就是自激）。
    const observer = observeContainerSize({ onResize: measure });
    observer.observe(anchor.parentElement ?? anchor);

    return () => {
      window.removeEventListener('resize', measure);
      observer.disconnect();
    };
  }, [open, anchorRef, align]);

  if (!open) return null;

  return createPortal(
    <>
      <button
        className="fixed inset-0 z-[999] w-full h-full cursor-default"
        onClick={onClose}
        aria-label={closeLabel}
        type="button"
      />
      {/* 容器**不要**加 `overflow-hidden`：它会把面板自己的 `shadow-*` 一起裁掉（阴影画在
          子元素边框盒之外）。收缩由面板自身的 `overflow-hidden` 保证 —— flex item 的自动
          最小尺寸在 `overflow != visible` 时降为 0。 */}
      <div ref={panelRef} data-testid="anchored-popover" className="fixed z-[1000] flex flex-col">
        {children}
      </div>
    </>,
    document.body,
  );
}
