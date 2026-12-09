/**
 * 浮层定位：**一条规则、一处实现**。
 *
 * 规则本身只有三句：优先放在下方、下方放不下就翻到上方、两侧都放不下就选空间大的一侧并限高；
 * 水平方向夹进视口。锚在窗口底边的状态栏浮层天然走「上方」分支（下方空间约为 0），不需要
 * 单独一套公式。
 *
 * 调用方**不得**再写内联定位 —— `bottom = innerHeight - rect.top + 4` 曾在 9 处各抄一遍，
 * 而「贴着触发器往下长」的写法（`absolute top-[calc(100%+4px)]`）连夹紧都没有：窗口矮一点，
 * 菜单/面板就有一半在视口外（2026-12-09 用户实测两次）。
 */

/** 面板最终落在锚点的哪一侧。 */
export type PanelSide = 'above' | 'below';

/** 浮层位置（`top` / `bottom` 按 `side` 二选一给出）。 */
export interface FloatingPanelPosition {
  /** 面板左边缘，已夹在 `[padding, innerWidth - width - padding]`。 */
  left: number;
  /** `side === 'below'` 时给出：面板顶边距视口顶的距离。 */
  top?: number;
  /** `side === 'above'` 时给出：面板底边距视口底的距离。 */
  bottom?: number;
  /** 落在锚点的哪一侧（调用方据此选 `top` / `bottom` 与动画原点）。 */
  side: PanelSide;
  /** 该侧可用高度上限 —— 面板必须据此收缩（内部滚动），否则会越出视口。 */
  maxHeight: number;
}

/** [`getFloatingPanelPosition`] 的输入。 */
export interface FloatingPanelOptions {
  /** 面板实测宽度（内容相关，只有 DOM 知道）。 */
  width: number;
  /**
   * 面板高度（或高度上限的估计）：用来判断「下方是否放得下」。
   *
   * 尚未渲染时传自己的高度上限即可 —— 估计偏大只会更早翻到上方，不会把面板推出视口。
   */
  height: number;
  /** 面板与锚点的间距。 */
  gap?: number;
  /** 与视口边缘的最小留白。 */
  padding?: number;
  /** 调用方自己的高度上限（与可用空间取小）。 */
  maxHeight?: number;
  /**
   * 水平对齐：面板**左缘**贴锚点左缘（默认），或**右缘**贴锚点右缘。
   *
   * 右簇的浮层（状态栏右侧的提示 / 通知）必须右对齐 —— 否则面板会从按钮向左长，
   * 把按钮本身盖住。两种对齐走同一套夹紧，所以是参数而不是第二个函数。
   */
  align?: 'left' | 'right';
}

/**
 * 计算浮层位置：翻转 + 限高 + 水平夹紧。
 *
 * @param anchorEl 触发器。
 * @param opts 面板尺寸与间距。
 */
export function getFloatingPanelPosition(
  anchorEl: HTMLElement,
  opts: FloatingPanelOptions,
): FloatingPanelPosition {
  const {
    width,
    height,
    gap = 4,
    padding = 8,
    maxHeight = Number.POSITIVE_INFINITY,
    align = 'left',
  } = opts;
  const rect = anchorEl.getBoundingClientRect();
  const spaceBelow = window.innerHeight - rect.bottom - gap - padding;
  const spaceAbove = rect.top - gap - padding;

  // 三档：放得下就按偏好（下方优先），都放不下就选空间更大的一侧。
  const side: PanelSide =
    height <= spaceBelow
      ? 'below'
      : height <= spaceAbove
        ? 'above'
        : spaceBelow >= spaceAbove
          ? 'below'
          : 'above';

  // 限高：该侧可用空间与调用方上限取小。空间为负（锚点贴边）时归零，由面板内部滚动兜住。
  const available = Math.max(0, side === 'below' ? spaceBelow : spaceAbove);

  let left = align === 'right' ? rect.right - width : rect.left;
  // 右对齐时「溢出右侧」只可能发生在面板比视口还宽的时候，夹紧公式仍然适用。
  if (left + width > window.innerWidth - padding) {
    left = window.innerWidth - width - padding;
  }
  if (left < padding) left = padding;

  return side === 'below'
    ? { left, top: rect.bottom + gap, side, maxHeight: Math.min(maxHeight, available) }
    : {
        left,
        bottom: window.innerHeight - rect.top + gap,
        side,
        maxHeight: Math.min(maxHeight, available),
      };
}
