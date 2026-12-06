/**
 * 层级 lane 的**图标外观**（对齐 IDEA 的 `Implementations` / `Overriding` 标记）。
 *
 * 视觉定案（2026-12-05，三方案对比后取「细描边圆圈 + 单箭头 + 角标」）：
 * - 接口/抽象声明行 → 细描边圆 + **向下**箭头 + 右下角实现数角标；
 * - 实现行 → 细描边圆 + **向上**箭头，无角标。
 *
 * 为什么不是实心圆 / 无圈纯箭头：
 * - 实心圆在深色主题里与断点红点同权重，两个彩色圆点并排会让 gutter 显得吵；
 * - 无圈纯箭头最安静，但缺少「这是一个可点的动作」的边界暗示，且与行号视觉粘连。
 *   细描边（55% 透明）既给出边界，又不会盖过代码本身。
 *
 * 为什么用 SVG 而不是 `⤓` / `⤒`：这两个字形在多数等宽字体里缺字或被回退成细竖线
 * （本项目 2026-12-04 实测），圆圈形态一旦缺字就彻底失去辨识度。
 *
 * **点击路由不在本文件**：列级 `domEventHandlers` 显式命中 `[data-gutter-contribution]`
 * → `onActivate`；本文件产出的元素只是纯视觉片段。
 */
import { EditorView } from '@codemirror/view';

import { hierarchyTitle } from './hierarchyLabels';
import type { HierarchyOverlayEntry } from './hierarchyOverlay';

/** 贡献 id（协议常量，与 `data-gutter-contribution` 逐字一致）。 */
export const HIERARCHY_CONTRIBUTION_ID = 'lsp-hierarchy';

const SVG_NS = 'http://www.w3.org/2000/svg';

/**
 * 图标路径（12×12 viewBox，与原型图逐字一致）：
 * - 接口侧：箭头**向下** + 下方基线（`implemented by`）；
 * - 实现侧：箭头**向上** + 上方基线（`overrides`）。
 */
const ARROW_DOWN = 'M6 1.9v6.3M3.3 6.1 6 8.8l2.7-2.7M2.4 10.4h7.2';
const ARROW_UP = 'M6 10.1V3.8M3.3 5.9 6 3.2l2.7 2.7M2.4 1.6h7.2';

function buildIconSvg(role: HierarchyOverlayEntry['role']): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('width', '12');
  svg.setAttribute('height', '12');
  svg.setAttribute('viewBox', '0 0 12 12');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('aria-hidden', 'true');

  const path = document.createElementNS(SVG_NS, 'path');
  path.setAttribute('d', role === 'interface' ? ARROW_DOWN : ARROW_UP);
  path.setAttribute('stroke', 'currentColor');
  path.setAttribute('stroke-width', '1.5');
  path.setAttribute('stroke-linecap', 'round');
  path.setAttribute('stroke-linejoin', 'round');
  svg.appendChild(path);

  return svg;
}

/**
 * 图标 DOM（`data-gutter-contribution` 由列级写入，与 run/test-status 同惯例）。
 *
 * **不画计数角标**（2026-12-05 定案）：计数已经在行尾 inlay（`1 implementation`）
 * 与 `title`（悬停）里，图标上再压一个数字是同一事实的第三份表示 —— 既挤又吵。
 * 图标只表达「这行有层级关系 + 方向」，数量交给 inlay。
 */
export function buildHierarchyElement(entry: HierarchyOverlayEntry): HTMLElement {
  const el = document.createElement('span');
  el.className = `cm-hierarchy-marker cm-hierarchy-marker--${entry.role}`;
  el.title = hierarchyTitle(entry.role, entry.count);
  el.appendChild(buildIconSvg(entry.role));
  return el;
}

/**
 * 图标样式：原型图的「箭头 + 基线」字形，14px 盒居中，无角标。
 *
 * 用不透明底色/描边都没有：原型图里它就是一个细线字形，靠颜色区分两侧
 * （接口蓝 / 实现灰），hover 提亮 —— 与断点红点、运行 play 图标的权重分开。
 */
export const hierarchyLensTheme = EditorView.theme({
  '.cm-hierarchy-marker': {
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    width: '14px',
    height: '14px',
    // 接口侧：蓝（有实现可看）；实现侧：中性灰（可回跳是次要信息）
    color: 'var(--accent-blue, #61afef)',
    opacity: '0.8',
    cursor: 'pointer',
    userSelect: 'none',
    transition: 'opacity 120ms ease, color 120ms ease',
  },
  '.cm-hierarchy-marker--implementation': {
    color: 'var(--text-muted, #9aa4af)',
  },
  '.cm-hierarchy-marker:hover': {
    opacity: '1',
    color: 'var(--accent-blue, #61afef)',
  },
});
