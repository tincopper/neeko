import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from 'react';

import { useMeasure } from '@/shared/hooks';
import {
  computeContextMenuPosition,
  type ContextMenuBounds,
} from '@/shared/utils/contextMenuPosition';

export interface ClampedAnchorPositionOptions {
  top: number;
  left: number;
  /**
   * 碰撞检测边界容器（编辑器主体区）：浮层夹紧在此矩形内，不得压上状态栏或相邻面板。
   * 缺省整个窗口视口。
   */
  containerRef?: RefObject<HTMLElement | null>;
  /** 量测完成前的尺寸估算（量测前不可见，仅供首帧夹紧；须为模块级常量保持引用稳定）。 */
  fallbackSize: { width: number; height: number };
}

export interface ClampedAnchorPosition {
  /** 挂到浮层根元素：量真实尺寸，尺寸变化（输入增高/错误条/目标行增减）自动重测。 */
  measureRef: (el: HTMLElement | null) => void;
  /** 浮层根是否已挂载 —— 量测完成前的隐藏判据（同 `ContextMenu`）。 */
  mounted: boolean;
  /** 夹紧后的左上角（视口坐标）。 */
  pos: { top: number; left: number };
  /** 生效边界容器矩形；无容器时为 null（此时限高按窗口）。 */
  bounds: ContextMenuBounds | null;
}

/**
 * 选区浮层（胶囊与展开面板）的定位：锚点同样由宿主给出（选区下缘），
 * 但只写 `top/left` 会在贴边选区上把浮层推出编辑器、压住状态栏与相邻面板。
 *
 * 规则与 git log 右键菜单同源（`computeContextMenuPosition`，边界可平移为容器矩形），
 * 与菜单的差别只有一个：菜单是瞬态浮层，面板/胶囊是持续交互面，所以在量测基础上多两路跟踪 ——
 * 容器尺寸变化（ResizeObserver，分栏拖动）与窗口 resize，都要重夹。容器位置的漂移
 * （相邻面板开关）由每次渲染后的布局期重测兜住（值未变则不写状态，避免自激循环）。
 */
export function useClampedAnchorPosition({
  top,
  left,
  containerRef,
  fallbackSize,
}: ClampedAnchorPositionOptions): ClampedAnchorPosition {
  const { containerRef: measureRef, node, width, height } = useMeasure();
  const [viewport, setViewport] = useState(() => ({
    width: window.innerWidth,
    height: window.innerHeight,
  }));
  const [bounds, setBounds] = useState<ContextMenuBounds | null>(null);

  // 布局期每次渲染都重测容器位置；值未变则连 setState 都不发（短路防自激重渲）。
  const lastBoundsRef = useRef<ContextMenuBounds | null>(null);
  const measureBounds = useCallback(() => {
    const el = containerRef?.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const last = lastBoundsRef.current;
    if (
      last &&
      last.left === rect.left &&
      last.top === rect.top &&
      last.width === rect.width &&
      last.height === rect.height
    ) {
      return;
    }
    const next: ContextMenuBounds = {
      left: rect.left,
      top: rect.top,
      width: rect.width,
      height: rect.height,
    };
    lastBoundsRef.current = next;
    setBounds(next);
  }, [containerRef]);

  // 每次渲染后布局期重测：容器被相邻面板挤位这类纯位置漂移没有 RO/事件通知，只能在渲染时读到。
  useLayoutEffect(() => {
    measureBounds();
  });

  useEffect(() => {
    const onResize = () => {
      setViewport({ width: window.innerWidth, height: window.innerHeight });
      measureBounds();
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [measureBounds]);

  // 容器尺寸变化（分栏拖动）不一定伴随本浮层渲染：ResizeObserver 补上。
  useEffect(() => {
    const el = containerRef?.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => measureBounds());
    ro.observe(el);
    return () => ro.disconnect();
  }, [containerRef, measureBounds]);

  const pos = useMemo(
    () =>
      computeContextMenuPosition({
        anchor: { x: left, y: top },
        // size 恒非空走实测/估算口径时，itemCount 估算不参与计算。
        size: width > 0 && height > 0 ? { width, height } : fallbackSize,
        itemCount: 0,
        viewport,
        // 无容器时生效边界即窗口视口（原点 0,0），与有容器走同一套平移夹紧。
        bounds: bounds ?? { left: 0, top: 0, width: viewport.width, height: viewport.height },
      }),
    [left, top, width, height, fallbackSize, viewport, bounds],
  );

  return { measureRef, mounted: node !== null, pos, bounds };
}
