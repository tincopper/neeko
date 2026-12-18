/** 夹紧边界矩形（视口坐标系）。 */
export interface ContextMenuBounds {
  left: number;
  top: number;
  width: number;
  height: number;
}

/**
 * Pointer-anchored context menu positioning (pure, unit-tested).
 *
 * 真实尺寸由 `ContextMenu` 挂载后测量（`getBoundingClientRect`）；`size` 为空或为 0
 * （jsdom 无布局）时退回估算值，保证测试与首帧也有合理的夹紧行为。
 *
 * 规则：
 * - 菜单默认左上角对齐指针；
 * - 右侧放不下时向视口内夹紧（留 `margin` 边距）；
 * - 纵向优先贴光标向下展开：底部放不下时只上移溢出量，
 *   `top = clamp(y, margin, max(margin, vh - height - margin))` —— 夹紧到底边，
 *   指针仍在菜单纵向范围内，禁止翻到光标上方（底边贴光标向上展开会盖住上方行、观感不跟随鼠标）；
 * - 菜单高于视口时 `top = margin`，溢出部分由 max-height + 滚动兜住。
 * - 给出 `bounds` 时整个规则平移到该矩形内（锚点先换算为局部坐标，夹紧后加回原点）：
 *   只夹窗口不够——浮层会压上状态栏/相邻面板，宿主须把自己的容器矩形传进来。
 */
export interface ContextMenuPositionOptions {
  anchor: { x: number; y: number };
  size: { width: number; height: number } | null;
  /** Used for the pre-measurement height fallback (items + separators). */
  itemCount: number;
  viewport: { width: number; height: number };
  margin?: number;
  /** 夹紧边界矩形；缺省整个视口（原点 0,0）。给出时以其宽高为有效视口。 */
  bounds?: ContextMenuBounds;
}

export function computeContextMenuPosition({
  anchor,
  size,
  itemCount,
  viewport,
  margin = 4,
  bounds,
}: ContextMenuPositionOptions): { left: number; top: number } {
  const width = size && size.width > 0 ? size.width : 220;
  const height = size && size.height > 0 ? size.height : itemCount * 28;

  // 有效视口：bounds 给出时平移到矩形局部坐标夹紧，再加回原点（规则只写一遍）。
  const originX = bounds?.left ?? 0;
  const originY = bounds?.top ?? 0;
  const vw = bounds?.width ?? viewport.width;
  const vh = bounds?.height ?? viewport.height;

  let left = anchor.x - originX;
  if (left + width > vw - margin) {
    left = vw - width - margin;
  }
  if (left < margin) left = margin;

  const maxTop = Math.max(margin, vh - height - margin);
  const top = Math.min(Math.max(anchor.y - originY, margin), maxTop);

  return { left: left + originX, top: top + originY };
}
