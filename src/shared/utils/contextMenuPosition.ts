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
 */
export interface ContextMenuPositionOptions {
  anchor: { x: number; y: number };
  size: { width: number; height: number } | null;
  /** Used for the pre-measurement height fallback (items + separators). */
  itemCount: number;
  viewport: { width: number; height: number };
  margin?: number;
}

export function computeContextMenuPosition({
  anchor,
  size,
  itemCount,
  viewport,
  margin = 4,
}: ContextMenuPositionOptions): { left: number; top: number } {
  const width = size && size.width > 0 ? size.width : 220;
  const height = size && size.height > 0 ? size.height : itemCount * 28;

  let left = anchor.x;
  if (left + width > viewport.width - margin) {
    left = viewport.width - width - margin;
  }
  if (left < margin) left = margin;

  const maxTop = Math.max(margin, viewport.height - height - margin);
  const top = Math.min(Math.max(anchor.y, margin), maxTop);

  return { left, top };
}
