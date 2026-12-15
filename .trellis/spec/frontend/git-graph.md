# Git History Graph 渲染规范

> Git commit history DAG 渲染的不变量、布局算法与渲染契约。

---

## 概述

`src/features/git/components/gitlog/` 下的 commit history graph 是一个 DAG（有向无环图）可视化组件。核心挑战：**在分页加载和虚拟滚动下保持线条连续性和列稳定性**。

核心文件：

| 文件 | 职责 |
|------|------|
| `CommitGraph.tsx` | SVG 渲染（节点、线段、曲线）；re-export 布局 API |
| `commitGraphLayout.ts` | 纯几何层：列布局算法与坐标换算（无 React 依赖） |
| `commitGraphCurves.ts` | 纯几何层：曲线路径、merge 衔接点、行最大 X 采样 |
| `useCommitLayout.ts` | 布局状态管理（useMemo 缓存） |
| `useGitLog.ts` | 数据加载（分页 overlap） |
| `CommitList.tsx` | DOM 列表 + 虚拟化 |
| `virtualScroll.ts` | 虚拟滚动计算 |

---

## 核心不变量（Invariants）

### 列恒等性（Column Identity）

**规则**：同一个 commit hash 在所有渲染中必须保持相同的列号（x）。

**原因**：如果列号变化，滚动时线条会水平跳动，破坏视觉连续性。

**实现**：`useCommitLayout` 使用 `useMemo`，只在 `commits` 数组身份变化时重新计算。由于 `useGitLog` 分页 overlap 保证 parent 已在视图内，新 page 的列分配只追加，不修改已有节点。

### 边端点精确性（Edge Endpoint Precision）

**规则**：每条边的路径必须精确起止于对应节点中心坐标（跨多行的 merge 边可在目标列 lane 入口衔接竖线段，整体路径经由 segment 继续到 parent 节点中心）。

**公式**：
```
nodeCenter(hash) = (col * BRANCH_SPACING + NODE_RADIUS * 2, row * ROW_HEIGHT + DOT_CENTER_Y)
```
几何常量：`BRANCH_SPACING = 8`、`NODE_RADIUS = 4`、`ROW_HEIGHT = 32`、`DOT_CENTER_Y = 9`。

**行内对齐**：dot / 线段 / 曲线端点与 commit **标题行（第一行）** 中心对齐，而不是行几何中心（`ROW_HEIGHT / 2`）；`DOT_CENTER_Y` 由默认字号 12px + leading-tight 的标题行中心推导（≈8.75px），`computeRowMaxX` 的曲线采样 Y 必须使用同一个偏移。

**禁止**：
- ❌ `endRow = node.y + 1` （估算）
- ✅ `endRow = parent.y` （实际坐标）

### 分支连续性（Branch Continuity）

**规则**：同一列内的分支线必须是连续的竖直线，覆盖该列从最顶端 commit 到底部 commit 的全部行。

**原因**：git graph 的视觉约定是"一条竖线 = 一个分支生命周期"。

**实现**：segment 合并——同一列的多个 segment 在渲染时视觉上相连，不应出现断裂。分支末端（branch child）所在的 lane，其 segment 结束在该 branch child 行；从 branch child 到 merge base 的跨行连线由 branch-out 曲线单独绘制，**禁止**把该 segment 延长到 merge base 前一行（会与曲线在中间行叠成双线）。

### 分页连续性（Pagination Continuity）

**规则**：加载更多数据时，新 page 的第一个 commit 的 parent 必须在视图内。

**实现**：`useGitLog.loadMore` 使用 `skip = commits.length - 1`（overlap 1 条）。

### 文字列与 Graph 的分层（Text Column Separation）

**规则**：每行 commit 文字的左内边距由**该行所有 graph 元素（竖线 + 曲线）在行中心 Y 处的实际最大 X** 决定；文字始终位于这些元素右侧，禁止用 z-index 让文字覆盖在曲线上方。

**原因**：
- 曲线是跨行的：一条从 col0 弯向 col2 的曲线会穿过中间行，仅看 commit 自身列无法避免遮挡
- 只有对每条曲线在**该行 Y 处采样实际路径 X**，才能保证文字不与任何线条重叠

**公式**：
```
rowMaxX(row) = max(覆盖该行的竖线 X, 所有曲线在 row * ROW_HEIGHT + DOT_CENTER_Y 处的贝塞尔 X)
textLeft(row) = rowMaxX(row) + TEXT_AFTER_DOT_GAP
```

**实现**：`computeRowMaxX(commits)` 与 `CommitGraph` 渲染共用同一套几何（`nodeXY` / `curveControlPoints`），保证采样路径与绘制路径一致。曲线 Y 单调（控制点 Y 在端点之间），用二分法求 `bezierXAtY`。

**禁止**：
- ❌ `textLeft = textLeftForCol(node.x, ...)`（只看 commit 自身列，交叉曲线仍会遮挡）
- ❌ `textLeft = rowGraphWidth + TEXT_AFTER_DOT_GAP`（所有行统一对齐，简单行浪费空间）
- ❌ 文字在曲线上方（z-index 覆盖），而非曲线右侧
- ✅ `textLeft = computeRowMaxX(commits)[row] + TEXT_AFTER_DOT_GAP`（按曲线实际路径采样）

---

## 算法：computeLayout

### 输入
- `commits: CommitEntry[]` — 按拓扑序排列（commits[0] = HEAD，最新）

### 输出
- `nodes: CommitNode[]` — 每个 commit 的 (x, y, color)
- `segments: BranchSegment[]` — 每列的竖直线段
- `totalCols: number` — 总列数
- `maxColUsed: number` — 实际使用的最大列号
- `truncatedRows: number[]` — 分页截断行标记

### 列分配规则

1. **HEAD（无 children）** → 新建一列
2. **有 branch children（child.parents[0] === commit.hash）** → 继承最左侧 branch child 的列
3. **只有 merge children** → 从 `maxChildX + 1` 开始找"最后一个 segment 已结束"的列；若无，新建

### 颜色分配

按 `branchOrder % LANE_COLORS.length` 循环。同一分支的所有 commit 共享同一 branchOrder。

---

## 渲染契约

### SVG 尺寸

```
width  = (maxColUsed + 1) * BRANCH_SPACING + NODE_RADIUS * 4
height = commits.length * ROW_HEIGHT + expandOffsetY
```

### 元素层次

1. **直线段**（`<line>`）— 列内竖线
2. **曲线**（`<path>`）— branch-out / merge 曲线
3. **节点**（`<circle>`）— commit 圆点，画在最上层遮住线端
4. **截断标记**（`<polygon>`）— 分页边界指示

### 曲线路径与连线去重

贝塞尔曲线公式（来自 DoltHub）：

```
cx1 = start[0] * 0.1 + end[0] * 0.9
cy1 = start[1] * 0.6 + end[1] * 0.4
cx2 = start[0] * 0.03 + end[0] * 0.97
cy2 = start[1] * 0.4 + end[1] * 0.6
```

连线去重规则（避免双线叠加 / 毛边）：

- **branch-out 边**（parent → 跨列 branch child）：segment 只画到 branch child 行，曲线从 parent 节点中心连到 child 节点中心，承担余下竖直段与入点弯曲。
- **merge 边**（merge commit → 第 2+ parent，跨列）：parent 紧邻下一行时直连 parent 节点中心；跨多行时曲线只弯到 `(parent.x, node.y + 1)` 的 lane 入口，余下竖直段由 parent 列 segment 承担。
- **同列边**（`parent.x === node.x`）：完全由 segment 覆盖，不绘制曲线（否则与竖线重叠加粗）。
- `computeRowMaxX` 采样与渲染共用 `mergeCurveEnd` 等几何助手；曲线只采样中心 Y 落在端点行区间内的行（按行中心四舍五入），不得把端点 X 溢出计入相邻行的 `textLeft`。
- `bezierXAtY` 必须同时支持 Y 递增（merge/向下）与递减（branch-out/向上）方向：二分的比较方向随端点 Y 方向翻转。

---

## 性能约束

| 指标 | 要求 |
|------|------|
| 布局计算 | O(n)，n = commits.length |
| 重渲染触发 | 仅 commits/selectedHash/hoveredHash/expand 变化 |
| 虚拟滚动 | 只渲染 viewport + overscan 内的行 |
| 内存 | nodesMap 和 segments 用 useMemo 缓存 |

---

## 常见陷阱

### 1. 估算端点

```typescript
// ❌ 错误：估算 endRow
const endRow = node.y + 1 > parent.y ? parent.y : node.y + 1;
const end = xy(parent.x, endRow);

// ✅ 正确：使用实际节点坐标
const end = xy(parent.x, parent.y);
```

### 2. 分页无 overlap

```typescript
// ❌ 错误：parent 丢失
fetchCommits(commits.length, true, PAGE_SIZE);

// ✅ 正确：overlap 1 条
const skip = commits.length > 0 ? commits.length - 1 : 0;
fetchCommits(skip, true, PAGE_SIZE);
```

### 3. 每帧重算布局

```typescript
// ❌ 错误：每次渲染都重算
const layout = computeLayout(commits);

// ✅ 正确：useMemo 缓存
const layout = useMemo(() => computeLayout(commits), [commits]);
```

### 4. segment start === end 时跳过

```typescript
// ❌ 错误：孤立节点无线
if (seg.start === endRow) return null;

// ✅ 正确：单行 segment 画 1px 竖线保持视觉延续
if (seg.start === endRow) {
  return <line x1={x} y1={y1} x2={x} y2={y1 + 1} stroke={color} strokeWidth={LINE_W} />;
}
```


## GraphMetrics 参数化（Git 日志面板单行页）

`commitGraphLayout.ts` 导出 `GraphMetrics`（`rowHeight` / `dotCenterY` / `branchSpacing` / `nodeRadius`）
与两份常量：

- `DEFAULT_GRAPH_METRICS`（32 / 9）—— Git Control History tab 的默认几何，所有既有调用不传
  metrics 时输出与旧实现逐字节等价；
- `LOG_PAGE_GRAPH_METRICS`（28 / 14）—— 底部 Git 日志面板的单行紧凑行高。

`nodeX` / `nodeXY` / `rowCenterY` / `computeRowMaxX` 接受可选的 metrics 参数；`CommitGraph` 接受
`metrics?: GraphMetrics`。**不得**在单行页复制第二套 DAG 布局或曲线算法；行高变化只走 metrics 参数。
`computeRowMaxX` 的曲线采样必须用 `metrics.rowHeight` / `metrics.dotCenterY` 定位行中心线（与
`CommitGraph` 的 y 坐标同源），否则新增行高下文字避让会漂移。

---

## 测试要求

| 场景 | 测试 |
|------|------|
| 线性历史 | 所有节点在列 0，单条 segment 覆盖全部行 |
| branch + merge | 分支节点在不同列，merge 曲线端点精确连接 |
| 分页截断 | `truncatedRows` 正确标记，segment 不提前关闭 |
| 布局稳定性 | 相同 commits 输入，多次计算输出 identical |
| 文字避让 | `computeRowMaxX` 对交叉曲线采样，`textLeft` 不小于任何经过该行的线条 X |
| 曲线采样 | `bezierXAtY` 在端点与中点处收敛到贝塞尔解析值 |

---

## 相关文件

- `src/features/git/components/gitlog/CommitGraph.tsx` — 布局 + 渲染
- `src/features/git/components/gitlog/useCommitLayout.ts` — 持久化布局
- `src/features/git/components/gitlog/useGitLog.ts` — 分页加载
- `src/features/git/components/gitlog/__tests__/commitGraph.test.ts` — 单元测试
- `src/features/git/components/gitlog/virtualScroll.ts` — 虚拟滚动
