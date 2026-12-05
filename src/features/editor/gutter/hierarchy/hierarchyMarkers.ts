/**
 * 层级 lens 的**图标外观**（纯 DOM + 主题，无状态、无事件监听）。
 *
 * 图标语义（IDEA 同构）：
 * - `⤓N`：本行是接口/抽象声明，有 N 个实现（N ≥ 1）→ 点开候选列表或直跳；
 * - `⤒`：本行是实现，有可回跳的接口/trait 声明 → 直跳。
 *
 * 为什么用文本字形而不是 SVG：两个字形本身就是 IDEA 的语义（下箭头=实现、上箭头=父），
 * 且 `⤓` + 数字在一格里比图标 + 徽标更省横向空间（gutter 只有 16px 起）。
 *
 * **点击路由不在本文件**：统一 gutter 列级委托按 `data-gutter-contribution` 显式命中
 * → 贡献的 `onClick`；本文件产出的元素只是纯视觉片段（与 run/test-status 同构）。
 */
import { EditorView } from '@codemirror/view';

import { hierarchyGlyph, hierarchyTitle } from './hierarchyLabels';
import type { HierarchyOverlayEntry } from './hierarchyOverlay';

/** 贡献 id（协议常量，与 `data-gutter-contribution` 逐字一致）。 */
export const HIERARCHY_CONTRIBUTION_ID = 'lsp-hierarchy';

/** 图标 DOM（`data-gutter-contribution` 由贡献层写入，与 run/test-status 同惯例）。 */
export function buildHierarchyElement(entry: HierarchyOverlayEntry): HTMLElement {
  const el = document.createElement('span');
  el.className = `cm-hierarchy-marker cm-hierarchy-marker--${entry.role}`;
  el.textContent = hierarchyGlyph(entry.role, entry.count);
  el.title = hierarchyTitle(entry.role, entry.count);
  return el;
}

/** 图标样式（颜色走主题 token；字形比正文小一号，避免撑大 gutter 行高）。 */
export const hierarchyLensTheme = EditorView.theme({
  '.cm-hierarchy-marker': {
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    fontSize: '10px',
    lineHeight: '1',
    cursor: 'pointer',
    userSelect: 'none',
    // 字形本身带箭头语义，颜色只区分「有实现」与「有父声明」
    color: 'var(--accent-blue, #61afef)',
  },
  '.cm-hierarchy-marker--implementation': {
    color: 'var(--text-tertiary, #7f8c98)',
  },
});
