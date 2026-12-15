import type { CommitEntry } from '@/features/git/types';

import {
  DEFAULT_GRAPH_METRICS,
  computeLayout,
  nodeX,
  nodeXY,
  type CommitNode,
  type GraphMetrics,
} from './commitGraphLayout';

// ── 曲线路径（DoltHub curvePath 公式） ────────────────────────────────────

export function curvePath(start: [number, number], end: [number, number]): string {
  const cx1 = start[0] * 0.1 + end[0] * 0.9;
  const cy1 = start[1] * 0.6 + end[1] * 0.4;
  const cx2 = start[0] * 0.03 + end[0] * 0.97;
  const cy2 = start[1] * 0.4 + end[1] * 0.6;
  return `M ${start[0]} ${start[1]} C ${cx1} ${cy1}, ${cx2} ${cy2}, ${end[0]} ${end[1]}`;
}

/** 与 curvePath 相同的三次贝塞尔控制点（P1、P2）。 */
function curveControlPoints(
  start: [number, number],
  end: [number, number],
): [[number, number], [number, number]] {
  const cx1 = start[0] * 0.1 + end[0] * 0.9;
  const cy1 = start[1] * 0.6 + end[1] * 0.4;
  const cx2 = start[0] * 0.03 + end[0] * 0.97;
  const cy2 = start[1] * 0.4 + end[1] * 0.6;
  return [
    [cx1, cy1],
    [cx2, cy2],
  ];
}

/** 三次贝塞尔在 t 处的点。 */
function bezierPoint(
  p0: [number, number],
  p1: [number, number],
  p2: [number, number],
  p3: [number, number],
  t: number,
): [number, number] {
  const mt = 1 - t;
  return [
    mt * mt * mt * p0[0] + 3 * mt * mt * t * p1[0] + 3 * mt * t * t * p2[0] + t * t * t * p3[0],
    mt * mt * mt * p0[1] + 3 * mt * mt * t * p1[1] + 3 * mt * t * t * p2[1] + t * t * t * p3[1],
  ];
}

/**
 * 二分法求三次贝塞尔曲线在 targetY 处的 X。
 *
 * 前提：控制点 Y 都在端点 Y 之间（curveControlPoints 公式保证），
 * 因此 B(t).y 单调，二分法收敛可靠。
 */
export function bezierXAtY(
  p0: [number, number],
  p1: [number, number],
  p2: [number, number],
  p3: [number, number],
  targetY: number,
): number {
  const minY = Math.min(p0[1], p3[1]);
  const maxY = Math.max(p0[1], p3[1]);
  if (targetY <= minY) return p0[1] < p3[1] ? p0[0] : p3[0];
  if (targetY >= maxY) return p0[1] < p3[1] ? p3[0] : p0[0];
  const ascending = p3[1] > p0[1];
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 60; i++) {
    const mid = (lo + hi) / 2;
    const y = bezierPoint(p0, p1, p2, p3, mid)[1];
    // 兼容 y 递增（merge/向下）与递减（branch-out/向上）两个方向
    if (y < targetY === ascending) lo = mid;
    else hi = mid;
  }
  return bezierPoint(p0, p1, p2, p3, (lo + hi) / 2)[0];
}

/**
 * merge 边（第 2+ parent）的曲线终点。
 *
 * parent 紧邻下一行时直连 parent 节点中心；跨多行时曲线只弯到 parent 所在列
 * 下一行的 lane 入口，余下竖直段由该列 segment 承担——否则曲线会与竖线在
 * 中间行双线重叠，形成毛边/加粗线。
 */
export function mergeCurveEnd(
  node: CommitNode,
  parent: CommitNode,
  point: (col: number, row: number) => [number, number],
): [number, number] {
  return parent.y > node.y + 1 ? point(parent.x, node.y + 1) : point(parent.x, parent.y);
}

/**
 * 计算每行的最大 graph X（竖线 + 曲线在该行 Y 处的实际路径）。
 *
 * textLeft(row) = rowMaxX[row] + TEXT_AFTER_DOT_GAP，保证文字始终位于
 * 该行所有 graph 元素（含交叉曲线）的右侧，不被遮挡。
 * 与 CommitGraph 渲染共用同一套几何（nodeXY / curveControlPoints / mergeCurveEnd）。
 */
export function computeRowMaxX(
  commits: CommitEntry[],
  metrics: GraphMetrics = DEFAULT_GRAPH_METRICS,
): number[] {
  if (commits.length === 0) return [];
  const { nodes, segments } = computeLayout(commits);
  const n = commits.length;
  const rowMaxX = new Array<number>(n).fill(0);

  // 1. 竖线 segment 覆盖的行
  for (const seg of segments) {
    const endRow = seg.end === Infinity ? n - 1 : seg.end;
    const x = nodeX(seg.col, metrics);
    for (let r = seg.start; r <= endRow; r++) {
      if (x > rowMaxX[r]) rowMaxX[r] = x;
    }
  }

  // 2. 曲线采样：merge（第二+ parent）与 branch-out 曲线
  const nodesMap = new Map<string, CommitNode>();
  for (const node of nodes) nodesMap.set(node.hash, node);

  const sampleCurve = (p0: [number, number], p3: [number, number]) => {
    const [p1, p2] = curveControlPoints(p0, p3);
    const minY = Math.min(p0[1], p3[1]);
    const maxY = Math.max(p0[1], p3[1]);
    const maxX = Math.max(p0[0], p1[0], p2[0], p3[0]);
    // 端点 Y 总在行中心线（row * ROW_HEIGHT + DOT_CENTER_Y）：只采样中心落在
    // [minY, maxY] 内的行，避免 ceil/floor 把相邻行也按端点 X 计入（会虚增下一行 textLeft）
    const firstRow = Math.max(0, Math.round((minY - metrics.dotCenterY) / metrics.rowHeight));
    const lastRow = Math.min(n - 1, Math.round((maxY - metrics.dotCenterY) / metrics.rowHeight));
    for (let r = firstRow; r <= lastRow; r++) {
      if (rowMaxX[r] >= maxX) continue; // 该行已比曲线最右点更靠右，跳过
      const x = bezierXAtY(p0, p1, p2, p3, r * metrics.rowHeight + metrics.dotCenterY);
      if (x > rowMaxX[r]) rowMaxX[r] = x;
    }
  };

  const point = (col: number, row: number): [number, number] => nodeXY(col, row, -1, 0, metrics);
  for (const node of nodes) {
    const start = point(node.x, node.y);
    // merge 曲线：node → parents[1..N]（同列由 segment 覆盖，不重复画曲线）
    for (let p = 1; p < node.parents.length; p++) {
      const parent = nodesMap.get(node.parents[p]);
      if (!parent || parent.x === node.x) continue;
      sampleCurve(start, mergeCurveEnd(node, parent, point));
    }
    // branch-out 曲线：node → branch children（跨列）
    for (const childHash of node.children) {
      const child = nodesMap.get(childHash);
      if (!child) continue;
      if (child.parents[0] === node.hash && child.x !== node.x) {
        sampleCurve(start, point(child.x, child.y));
      }
    }
  }

  return rowMaxX;
}
