/**
 * 层级条目的**展示文案**（纯字符串，无 CodeMirror / 无 React 依赖）。
 *
 * 为什么单列成模块：同一份文案有两个渲染面 —— gutter 图标（`hierarchyMarkers`）与
 * 状态栏提示（`store/hierarchyCursorStore` 的公开 read surface）。两处各拼一份
 * 字符串的后果正是 1.4 的验收点会失效：`⤓3` 与「3 implementations」计数不同步
 * （一个是 `targets.length`、另一个是手算的 `count`，改一处忘另一处不会报错）。
 *
 * 因此这里是**唯一实现**：消费侧只允许调这两个函数，不允许自己拼字形。
 */
import type { HierarchyRole } from '@/features/lsp';

/**
 * 图标文案：正向 `⤓N`，反向 `⤒`（反向通常只有一个接口/trait，不占位显示数字）。
 */
export function hierarchyGlyph(role: HierarchyRole, count: number): string {
  return role === 'interface' ? `⤓${count}` : '⤒';
}

/** tooltip 文案（`title`）：计数与目标语义，供悬停确认。 */
/**
 * 行内 inlay 文案（IDEA 形态）；实现侧返回 `null` = 不画。
 *
 * 与 `hierarchyGlyph` 同属「计数 → 文案」的单一实现：状态栏、gutter、inlay 三处
 * 共用同一份语义，任何一处改文案都不会分叉。
 */
export function hierarchyInlayText(role: HierarchyRole, count: number): string | null {
  if (role !== 'interface' || count < 1) return null;
  return count === 1 ? '1 implementation' : `${count} implementations`;
}

export function hierarchyTitle(role: HierarchyRole, count: number): string {
  if (role === 'interface') return `${count} implementation${count === 1 ? '' : 's'}`;
  return count === 1 ? 'Super method' : `${count} super methods`;
}
