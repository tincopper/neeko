/**
 * 文件树行高的**唯一定义处**（虚拟列表估计值与行 CSS 必须同源）。
 *
 * 为什么需要这个模块：行高有两处读者 —— `FileTreeList` 的 `estimateSize`（虚拟列表
 * 按它排 `translateY`）与 `FileTreeRow` / `InlineNameInput` 的实际 CSS 高度。
 * 两处各写一份时，字号一变就会失配：列表先按旧估计值布局，`measureElement` 修正前
 * 所有行**重叠渲染**（2026-12-17 实机症状：两行文字叠在一起）。
 *
 * 行内容 = `text-[var(--font-size)]` + `leading-normal`（≈1.5 倍）+ 上下各 2px。
 */
export const ROW_VERTICAL_PADDING_PX = 4;
/** `leading-normal` 的字号倍数（Tailwind 默认 1.5）。 */
export const ROW_LINE_HEIGHT_RATIO = 1.5;
/** 默认界面字号（与 `DEFAULT_CONFIG.appearanceFontSize` 同值）。 */
export const DEFAULT_UI_FONT_SIZE = 12;

/** CSS 高度表达式（行组件直接用作 `height`）。 */
export const ROW_HEIGHT_CSS = `calc(var(--font-size) * ${ROW_LINE_HEIGHT_RATIO} + ${ROW_VERTICAL_PADDING_PX}px)`;

/** 给定字号时的行高（px），供虚拟列表 `estimateSize` 使用。 */
export function estimateRowHeight(uiFontSize: number): number {
  const px = Number.isFinite(uiFontSize) && uiFontSize > 0 ? uiFontSize : DEFAULT_UI_FONT_SIZE;
  return Math.round(px * ROW_LINE_HEIGHT_RATIO) + ROW_VERTICAL_PADDING_PX;
}
