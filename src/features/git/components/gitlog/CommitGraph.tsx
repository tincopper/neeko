import React, { useMemo } from 'react';

import type { CommitEntry } from '@/features/git/types';

import { curvePath, mergeCurveEnd } from './commitGraphCurves';
import {
  BRANCH_SPACING,
  NODE_RADIUS,
  ROW_HEIGHT,
  computeLayout,
  laneColor,
  nodeX,
  nodeXY,
  rowCenterY,
  type CommitNode,
} from './commitGraphLayout';

export {
  BRANCH_SPACING,
  DOT_CENTER_Y,
  NODE_RADIUS,
  ROW_HEIGHT,
  computeLayout,
  laneColor,
} from './commitGraphLayout';
export { bezierXAtY, computeRowMaxX } from './commitGraphCurves';
export type { BranchSegment, CommitNode } from './commitGraphLayout';

/** 线宽（仅渲染层使用） */
export const LINE_W = 1.5;

interface CommitGraphProps {
  commits: CommitEntry[];
  selectedHash: string | null;
  onSelectCommit: (hash: string) => void;
  hoveredHash?: string | null;
  /** Row index after which an inline expand is open (-1 = none). */
  expandAfterRow?: number;
  /** Pixel height of the inline expand panel to offset subsequent rows. */
  expandOffsetY?: number;
}

// ── React 组件 ─────────────────────────────────────────────────────────────

const CommitGraph: React.FC<CommitGraphProps> = ({
  commits,
  selectedHash,
  hoveredHash,
  expandAfterRow = -1,
  expandOffsetY = 0,
}) => {
  const { nodes, segments, maxColUsed, truncatedRows } = useMemo(
    () => computeLayout(commits),
    [commits],
  );

  // nodesMap for quick lookup
  const nodesMap = useMemo(() => {
    const m = new Map<string, CommitNode>();
    for (const n of nodes) m.set(n.hash, n);
    return m;
  }, [nodes]);

  if (commits.length === 0) return null;

  const offset = expandAfterRow >= 0 ? expandOffsetY : 0;

  // 动态宽度：只到实际最右列的右边缘 + 少量 padding
  const svgWidth = (maxColUsed + 1) * BRANCH_SPACING + NODE_RADIUS * 4;
  // 高度包含行内 expand 占位，避免后续节点被裁切
  const svgHeight = commits.length * ROW_HEIGHT + offset;

  const xy = (col: number, row: number): [number, number] =>
    nodeXY(col, row, expandAfterRow, offset);

  return (
    <div className="shrink-0" style={{ width: svgWidth, minWidth: svgWidth }}>
      <svg width={svgWidth} height={svgHeight} style={{ display: 'block', overflow: 'visible' }}>
        {/* ── 直线段（每条分支在其列内的竖线） ── */}
        {segments.map((seg, si) => {
          const endRow = seg.end === Infinity ? commits.length - 1 : seg.end;
          const x = nodeX(seg.col);
          // start === end 表示单行孤立段，画 1px 竖线保持视觉延续
          if (seg.start === endRow) {
            const y = rowCenterY(seg.start, expandAfterRow, offset);
            return (
              <line
                key={`seg-${si}`}
                x1={x}
                y1={y}
                x2={x}
                y2={y + 1}
                stroke={laneColor(seg.branchOrder)}
                strokeWidth={LINE_W}
                strokeLinecap="round"
              />
            );
          }
          const y1 = rowCenterY(seg.start, expandAfterRow, offset);
          const y2 = rowCenterY(endRow, expandAfterRow, offset);
          // 若线段跨越 expand 行，在中间插入竖直间隙对应的折线（用两段 line）
          const color = laneColor(seg.branchOrder);
          const crossesExpand =
            offset > 0 &&
            expandAfterRow >= 0 &&
            seg.start <= expandAfterRow &&
            endRow > expandAfterRow;

          if (crossesExpand) {
            const yAtExpand = rowCenterY(expandAfterRow, expandAfterRow, 0);
            const yAfterExpand = rowCenterY(expandAfterRow + 1, expandAfterRow, offset);
            return (
              <g key={`seg-${si}`}>
                <line
                  x1={x}
                  y1={y1}
                  x2={x}
                  y2={yAtExpand}
                  stroke={color}
                  strokeWidth={LINE_W}
                  strokeLinecap="round"
                />
                {/* bridge across expand panel */}
                <line
                  x1={x}
                  y1={yAtExpand}
                  x2={x}
                  y2={yAfterExpand}
                  stroke={color}
                  strokeWidth={LINE_W}
                  strokeOpacity={0.35}
                />
                <line
                  x1={x}
                  y1={yAfterExpand}
                  x2={x}
                  y2={y2}
                  stroke={color}
                  strokeWidth={LINE_W}
                  strokeLinecap="round"
                />
              </g>
            );
          }

          return (
            <line
              key={`seg-${si}`}
              x1={x}
              y1={y1}
              x2={x}
              y2={y2}
              stroke={color}
              strokeWidth={LINE_W}
              strokeLinecap="round"
            />
          );
        })}

        {/* ── 曲线（branch-out 和 merge） ── */}
        {nodes.map((node) => {
          const curves: React.ReactNode[] = [];

          // 1. Merge 曲线：从本 commit 到第二+ parent（合并线，向下弯）
          for (let p = 1; p < node.parents.length; p++) {
            const parent = nodesMap.get(node.parents[p]);
            if (!parent || parent.x === node.x) continue;
            const start = xy(node.x, node.y);
            const end = mergeCurveEnd(node, parent, xy);
            curves.push(
              <path
                key={`merge-${node.hash}-${p}`}
                d={curvePath(start, end)}
                stroke={parent.color}
                strokeWidth={LINE_W}
                strokeLinecap="round"
                fill="none"
              />,
            );
          }

          // 2. Branch-out 曲线：从本 commit 到 branch children（分叉线，向上弯）
          node.children.forEach((childHash) => {
            const child = nodesMap.get(childHash);
            if (!child) return;
            if (child.parents[0] === node.hash && child.x !== node.x) {
              const start = xy(node.x, node.y);
              const end = xy(child.x, child.y);
              curves.push(
                <path
                  key={`branch-${node.hash}-${childHash}`}
                  d={curvePath(start, end)}
                  stroke={child.color}
                  strokeWidth={LINE_W}
                  strokeLinecap="round"
                  fill="none"
                />,
              );
            }
          });

          return curves;
        })}

        {/* ── Commit dot（画在最上层，遮住线端） ── */}
        {nodes.map((node) => {
          const [cx, cy] = xy(node.x, node.y);
          const isHovered = node.hash === hoveredHash;
          const isSelected = node.hash === selectedHash;
          // Soft ring instead of scale — keeps graph/text hover visually aligned
          // over the full-row background highlight.
          const showRing = isHovered || isSelected;
          const ringRadius = NODE_RADIUS + (isSelected ? 2.5 : 2);
          return (
            <g key={`dot-${node.hash}`}>
              {showRing ? (
                <circle
                  cx={cx}
                  cy={cy}
                  r={ringRadius}
                  fill="none"
                  stroke={node.color}
                  strokeWidth={isSelected ? 1.5 : 1}
                  strokeOpacity={isSelected ? 0.9 : 0.55}
                />
              ) : null}
              <circle cx={cx} cy={cy} r={NODE_RADIUS} fill={node.color} />
            </g>
          );
        })}

        {/* Truncation markers for paged mode */}
        {truncatedRows.map((row) => {
          const node = nodes[row];
          if (!node) return null;
          const [cx, cy] = xy(node.x, row);
          const y1 = cy + NODE_RADIUS;
          const y2 = y1 + 8;
          return (
            <g key={`trunc-${row}`}>
              <line
                x1={cx}
                y1={y1}
                x2={cx}
                y2={y2}
                stroke={node.color}
                strokeWidth={LINE_W}
                strokeDasharray="3,2"
                strokeOpacity={0.5}
              />
              <polygon
                points={`${cx - 3},${y2} ${cx + 3},${y2} ${cx},${y2 + 4}`}
                fill={node.color}
                fillOpacity={0.5}
              />
            </g>
          );
        })}
      </svg>
    </div>
  );
};

export default React.memo(CommitGraph);
