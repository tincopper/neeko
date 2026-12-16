# T2 gutter 增量求值：推模型 + RangeSet 归并

> 父任务：`.trellis/tasks/12-16-perf-main-thread-audit`（根因 RC2）
> 依赖：无（与 T1/T3 可并行）。改动集中在 editor 域内部与 gutter 接口。

## Goal

把「每个 CodeMirror 事务都全量重建所有 gutter markers（O(M²) + JSON.stringify 比较）」
改成 **state 驱动、按变化求值** 的模型：单个事务的 gutter 成本与文件内标记数解耦。

## 根因证据

1. `node_modules/@codemirror/view/dist/index.js:11631-11637`（`Gutter.update`）：
   **无条件** `this.config.markers(update.view)` —— 任何事务（含 effect-only）都调用。
2. `src/features/editor/gutter/registry.ts:181-247`：统一 gutter 的 `markers(view)` 每次：
   - 对每个贡献 `linesOf(state)`（`runContribution.ts:133-148` 迭代整个 RangeSet）；
   - 对每个候选行 `markersOf(state,line)` → `runAtLine`（`runContribution.ts:151-160`）
     **从头**再迭代一遍 → 总 O(M²)（M = 可运行/测试行数）；
   - `test-status`（`testStatusContribution.ts:129-137`）同样 `runLinesOf` + `runAtLine`；
   - 排序 + `RangeSetBuilder` 重建；
   - 结果比较 `ComposedMarker.eq` → `payloadEqual` → `JSON.stringify(a)===JSON.stringify(b)`
     （`registry.ts:53-60, 80-89`）每个 marker 每次 update 做两次序列化。
3. 同类问题：`git-change/index.ts:109-133`（changeGutter 每次全量重建）、
   `hierarchyGutterColumn.ts:110-150`（每次排序 + 重建）。

## Requirements

- R1 **推模型**：`GutterContribution` 改为提供（或缓存）当前 `EditorState` 的 markers
  结果，而不是 `linesOf + when + markersOf` 的拉模型逐行查询；统一 gutter 合并器每次只做
  多份 RangeSet 的归并（如 `RangeSet.of([...], true)`），成本 O(k)。
  - 具体形态由 design.md 定（候选：贡献提供 `markers(state): RangeSet<GutterMarker>`；
    或 state field 缓存 + 引用比较）。
- R2 **按 state 引用求值**：合并器/各 gutter 的 `markers(view)` 只在相关 state 变化时重建
  （`StateField` 引用变化 / `docChanged`），相同 state 重复调用命中缓存；
  effect-only 事务（无相关 field 变化）**不重建**。
- R3 **去掉 `JSON.stringify` 比较**：`ComposedMarker.eq` 改用显式稳定值比较（payload 身份 /
  版本号 / 稳定 key）。等值 payload 不重建 DOM，变值重建（语义保持）。
- R4 **行为不变**：统一 gutter 的渲染、点击路由（`onColumnClick`/gutterContributions）、
  同行冲突规则（run 优先于 breakpoint）、`cm-unified-gutter-cell` DOM 结构、
  列宽/主题、hierarchy column、change gutter 的既有外观与测试全部保持。
- R5 **接口变更影响面登记**：`GutterContribution` 的调用方
  （`gutter/contribution.ts`、`runContribution.ts`、`testStatusContribution.ts`、
  `breakpointContribution.ts`（参考实现，生产不装配）、registry 与全部相关单测）需同步。
- R6 TDD：先补「重复调用命中缓存 / effect-only 事务不重建 / 等值不重建 DOM」的失败测试。

## Acceptance Criteria

- [x] 同一 state 连续两次调用统一 gutter `markers()`：第二次不重新计算（增量测试：无关事务 0 次贡献 markers 调用）
- [x] effect-only 事务（如 `setLinkDeco` / `setGitBlameEffect` 无变化）不会重建统一 gutter markers
- [x] 含 M 个可运行行的文件：单次 markers() 不再出现 O(M²) 迭代（贡献 `markers(state)` 一次 O(M) 遍历；合并器 O(k) 归并）
- [x] `payloadEqual` / `JSON.stringify` 从 gutter 比较路径移除（改结构化 `payloadValueEqual`）
- [x] 全量相关测试通过（`pnpm check:quick` + `src/features/editor|lsp|git` 296 文件 / 2845 测试）
- [ ] 手工验证：在含大量测试用例的文件里点击/移动，CPU 明显下降（与 T1 合并验证）
