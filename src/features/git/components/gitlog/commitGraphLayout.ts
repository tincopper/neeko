import type { CommitEntry } from '@/features/git/types';

/**
 * ROW_HEIGHT 必须与 CommitList.tsx 中保持一致。
 * dot 中心 Y = i * ROW_HEIGHT + DOT_CENTER_Y（对齐 commit 标题行中心）
 */
export const ROW_HEIGHT = 32;
export const BRANCH_SPACING = 8; // 每列水平宽度（留出 dot 与相邻 lane 的呼吸空间）
export const NODE_RADIUS = 4; // commit dot 半径
/**
 * dot 中心相对行顶的 Y 偏移：对齐 commit 标题行（第一行）中心，而不是行几何中心。
 * 默认字号 12px / leading-tight 时标题行中心 ≈ 1.25 + 7.5 = 8.75px。
 */
export const DOT_CENTER_Y = 9;

/** 可参数化的图谱几何（默认值保持既有 Git Control History 行为逐字节不变）。 */
export interface GraphMetrics {
  rowHeight: number;
  dotCenterY: number;
  branchSpacing: number;
  nodeRadius: number;
}

export const DEFAULT_GRAPH_METRICS: GraphMetrics = {
  rowHeight: ROW_HEIGHT,
  dotCenterY: DOT_CENTER_Y,
  branchSpacing: BRANCH_SPACING,
  nodeRadius: NODE_RADIUS,
};

/** 底部 Git 日志面板的单行紧凑行高。 */
export const LOG_PAGE_GRAPH_METRICS: GraphMetrics = {
  ...DEFAULT_GRAPH_METRICS,
  rowHeight: 28,
  dotCenterY: 14,
};

const LANE_COLORS = [
  'var(--accent-blue)',
  'var(--accent-green)',
  'var(--accent-yellow)',
  'var(--accent-red)',
];

export function laneColor(branchOrder: number): string {
  return LANE_COLORS[branchOrder % LANE_COLORS.length];
}

/** 一段直线分支路径，列内从 start 行画到 end 行 */
export interface BranchSegment {
  col: number;
  /** 起始行（含） */
  start: number;
  /** 结束行（含），Infinity 表示延伸到末尾 */
  end: number;
  branchOrder: number;
}

/** 已计算位置的 commit 节点 */
export interface CommitNode {
  hash: string;
  parents: string[];
  children: string[];
  /** 列号 */
  x: number;
  /** 行号（拓扑序索引，0 = 最新） */
  y: number;
  /** 颜色（由 branchOrder 决定） */
  color: string;
}

// ── 核心算法：按 DoltHub computePosition.ts 实现 ───────────────────────────

/**
 * 构建 childrenMap：parent hash → [child hash...]
 */
function buildChildrenMap(commits: CommitEntry[]): Map<string, string[]> {
  const map = new Map<string, string[]>();
  for (const commit of commits) {
    for (const parentHash of commit.parents) {
      const list = map.get(parentHash) ?? [];
      list.push(commit.hash);
      map.set(parentHash, list);
    }
  }
  return map;
}

/**
 * 计算所有 commit 的 (x, y) 位置以及分支直线段。
 *
 * 算法来源：https://www.dolthub.com/blog/2024-08-07-drawing-a-commit-graph/
 *
 * commits[0] = 最新（顶部），按拓扑序排列。
 * y = 行索引（0-based），x = 列索引（0-based）。
 *
 * 三类 commit 的列分配：
 *   1. 无 children（HEAD commit）→ 新建一列
 *   2. 有 branch children（parents[0] === commit 的 child）→ 放到最左侧 branch child 所在列
 *   3. 只有 merge children → 从 maxChildX+1 开始找空位列
 */
export function computeLayout(commits: CommitEntry[]): {
  nodes: CommitNode[];
  segments: BranchSegment[];
  totalCols: number;
  maxColUsed: number;
  truncatedRows: number[];
} {
  if (commits.length === 0)
    return { nodes: [], segments: [], totalCols: 0, maxColUsed: 0, truncatedRows: [] };

  const childrenMap = buildChildrenMap(commits);

  // 按输入顺序（已是拓扑序）构建 CommitNode，初始 x=-1, y=index
  const commitsMap = new Map<string, CommitNode>();
  commits.forEach((c, i) => {
    commitsMap.set(c.hash, {
      hash: c.hash,
      parents: c.parents,
      children: childrenMap.get(c.hash) ?? [],
      x: -1,
      y: i,
      color: '',
    });
  });

  // columns[col] = BranchSegment[]，记录每列上的分支段
  const columns: BranchSegment[][] = [];
  const commitCols = new Map<string, number>(); // hash → col
  let branchOrder = 0;

  function updateSegmentEnd(col: number, end: number) {
    const segs = columns[col];
    if (segs && segs.length > 0) {
      segs[segs.length - 1].end = end;
    }
  }

  const truncatedRows: number[] = [];

  commits.forEach((commit, index) => {
    const node = commitsMap.get(commit.hash)!;
    // parent 在视图内：segment 延伸到 parent 行（由算法收尾）
    // parent 不在视图内（分页截断）或无 parent（root）：segment 终止在本行
    const hasVisibleParent = node.parents.some((p) => commitsMap.has(p));
    const isRoot = node.parents.length === 0;
    const end = isRoot || !hasVisibleParent ? index : Infinity;
    if (!isRoot && !hasVisibleParent) {
      truncatedRows.push(index);
    }

    // branch children：parents[0] === commit.hash 的 child
    const branchChildren = node.children.filter((childHash) => {
      const child = commitsMap.get(childHash);
      return child && child.parents[0] === commit.hash;
    });

    const isHead = node.children.length === 0;
    const hasBranchChildren = branchChildren.length > 0;

    let commitX: number;

    if (isHead) {
      // 类型 1：HEAD commit → 新建列
      commitX = columns.length;
      columns.push([{ col: commitX, start: index, end, branchOrder }]);
      branchOrder++;
    } else if (hasBranchChildren) {
      // 类型 2：有 branch children → 最左侧 branch child 所在列
      const branchChildCols = branchChildren
        .map((h) => commitCols.get(h))
        .filter((c): c is number => c !== undefined);

      commitX = Math.min(...branchChildCols);

      // 延伸本列的 segment 到当前行
      updateSegmentEnd(commitX, end);

      // 其他 branch child 列：竖线结束在该分支末端 commit（branch child）所在行；
      // 余下直到 merge base 的跨行连线由 branch-out 曲线单独绘制。
      // 不要把 segment 延伸到当前行 - 1，否则竖线与曲线在中间行叠成双线。
      const branchEndRows = new Map<number, number>();
      branchChildren.forEach((childHash) => {
        const child = commitsMap.get(childHash);
        const cx = commitCols.get(childHash);
        if (!child || cx === undefined || cx === commitX) return;
        branchEndRows.set(cx, Math.max(branchEndRows.get(cx) ?? -1, child.y));
      });
      branchEndRows.forEach((endRow, cx) => updateSegmentEnd(cx, endRow));
    } else {
      // 类型 3：只有 merge children → 找空位列
      let minChildY = Infinity;
      let maxChildX = -1;

      node.children.forEach((childHash) => {
        const child = commitsMap.get(childHash)!;
        if (child.y < minChildY) minChildY = child.y;
        const cx = commitCols.get(childHash) ?? -1;
        if (cx > maxChildX) maxChildX = cx;
      });

      // 从 maxChildX+1 开始找"最后一个 segment 已结束"的列
      const startSearch = maxChildX + 1;
      const slotIdx = columns.slice(startSearch).findIndex((segs) => {
        const last = segs[segs.length - 1];
        return minChildY >= last.end;
      });

      if (slotIdx === -1) {
        // 没有可用列，新建
        commitX = columns.length;
        columns.push([{ col: commitX, start: minChildY + 1, end, branchOrder }]);
        branchOrder++;
      } else {
        commitX = startSearch + slotIdx;
        columns[commitX].push({
          col: commitX,
          start: minChildY + 1,
          end,
          branchOrder,
        });
        branchOrder++;
      }
    }

    commitCols.set(commit.hash, commitX);
    node.x = commitX;
  });

  // 给每个 node 分配颜色（根据其所在列的 branchOrder）
  for (const node of commitsMap.values()) {
    const segs = columns[node.x];
    if (segs) {
      // 找包含当前行的 segment
      const seg = segs.find((s) => s.start <= node.y && node.y <= s.end);
      node.color = laneColor(seg ? seg.branchOrder : 0);
    } else {
      node.color = laneColor(0);
    }
  }

  // 展平所有 segments（用于画直线）
  const segments: BranchSegment[] = columns.flat();
  const totalCols = columns.length || 1;

  // 找到实际使用的最大列号（节点或 segment）
  let maxColUsed = 0;
  for (const node of commitsMap.values()) {
    if (node.x > maxColUsed) maxColUsed = node.x;
  }
  for (const seg of segments) {
    if (seg.col > maxColUsed) maxColUsed = seg.col;
  }

  return {
    nodes: Array.from(commitsMap.values()),
    segments,
    totalCols,
    maxColUsed,
    truncatedRows,
  };
}

// ── 坐标转换 ───────────────────────────────────────────────────────────────

/** 列号 → dot 中心 X（像素）。 */
export function nodeX(col: number, metrics: GraphMetrics = DEFAULT_GRAPH_METRICS): number {
  return col * metrics.branchSpacing + metrics.nodeRadius * 2;
}

/**
 * commit 节点在 SVG 里的像素坐标。
 * 当行内 expand 打开时，expand 行之后的节点整体下移 expandOffsetY，
 * 与 DOM 列表被撑开后的位置对齐。
 */
export function nodeXY(
  col: number,
  row: number,
  expandAfterRow = -1,
  expandOffsetY = 0,
  metrics: GraphMetrics = DEFAULT_GRAPH_METRICS,
): [number, number] {
  const extraY = expandAfterRow >= 0 && row > expandAfterRow ? expandOffsetY : 0;
  return [nodeX(col, metrics), row * metrics.rowHeight + metrics.dotCenterY + extraY];
}

/** 行中心 Y（用于线段端点），含 expand 偏移 */
export function rowCenterY(
  row: number,
  expandAfterRow = -1,
  expandOffsetY = 0,
  metrics: GraphMetrics = DEFAULT_GRAPH_METRICS,
): number {
  const extraY = expandAfterRow >= 0 && row > expandAfterRow ? expandOffsetY : 0;
  return row * metrics.rowHeight + metrics.dotCenterY + extraY;
}
