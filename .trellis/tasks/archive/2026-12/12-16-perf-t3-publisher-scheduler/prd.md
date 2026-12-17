# T3 发布合帧 + 派生请求统一调度

> 父任务：`.trellis/tasks/12-16-perf-main-thread-audit`（根因 RC3、RC4）
> 依赖：建议在 T1/T2 之后做（同一批 CPU 热点，先做低风险的 T1/T2 便于归因）。

## Goal

把编辑器「每个事务/每次停顿」上的**发布链**与**派生请求链**各自收口成单一、可合帧、
可取消的调度层：
- 发布（快照/光标/选区/工具栏/hierarchy 光标注）一帧最多一次、值不变不写；
- 编辑停顿后的派生（语法重建 / LSP didChange / documentSymbol+implementation / blame / diff）
  走同一个窗口与优先级调度，并给后台/隐藏 tab 加可见性门。

## 根因证据

1. `src/features/editor/hooks/viewStatePublisher.ts:66-108`（`updateListener`）：
   `selectionSet || geometryChanged || viewportChanged || docChanged` 时：
   - `saveSnapshot()` → 读 `scrollDOM.scrollTop`（强制同步布局）+ `JSON.stringify` selection；
   - `setCursorPosition` → 全局 store 写（状态栏等订阅者 re-render）；
   - `setSelectionLines` / `setToolbarPos` → `coordsAtPos(...)`（布局读）+ FileEditor setState。
2. `src/features/editor/gutter/hierarchy/hierarchyCursorProjection.ts:57-81`：每个 update
   无条件 `publish(view)` → store 写（虽有等值短路，但每事务一次 Map 读 + 调用）。
3. ４ 条彼此独立的「停顿后派生」链：`debouncedRefresh`（300ms，run codelens /
   blocked lines）、`hierarchyLoader`（400ms，`documentSymbol` + 视口内逐行
   `implementation`，4 并发）、`lsp-client` `autoSync`（500ms，`client.sync()` →
   `didChange`，Full 同步服务器为整篇文档 `invoke('lsp_transport')`）、completion 请求。
4. `useGitBlameEditor.ts:158-165`：`git-changed` 每次事件**立刻** `loadBlame`（无防抖，
   整文件 blame 数据 + dispatch）；`useGitChangeEditor` 有 300ms 防抖（其注释已注明
   `git-changed` 在 build 期间高频爆发）。且隐藏 tab（`display:none`）同样响应。
5. `@codemirror/lsp-client/dist/index.js:1879-1895`（`autoSync`）500ms → `client.sync()`。

## Requirements

- R1 **发布合帧**：把 `viewStatePublisher`（快照 / 光标 / 选区行 / 工具栏几何）与
  `hierarchyCursorProjection` 收口为一个 rAF 合帧的 publisher：
  - 一帧最多发布一次；
  - 强制布局读（`scrollTop` / `coordsAtPos` / `clientHeight`）一帧最多一次且仅在前述值
    需要时读；
  - 值没变（等值）不写 store / 不 setState；
  - 消费者不可见（隐藏 tab / 组件未挂载）时不发布。
- R2 **派生统一调度**：把上述 4 条派生链收进一个 scheduler（单一 debounce 窗口 / 优先级
  / latest-wins / 可取消）；「编辑停顿」后按优先级合批执行，同一窗口内不重复唤醒；
  - 组字（IME composition）期间维持既有延后语义（settle 后补一次），不破坏
    `editorComposition` gate 的契约。
- R3 **外部事件派生收口**：`git-changed` 驱动的 blame / file-diff 刷新走同一防抖窗
  （blame 当前无防抖）+ **可见性门**（非活动 tab 不拉）；事件只触发必要的单元。
- R4 **不改变可见行为**：光标位置/选区行/工具栏位置/快照恢复（`useEditorViewRestore` 与
  `useNavigateGoal` 契约）/hierarchy 提示/诊断/run markers/注释译文均保持现状；
  `editorViewState` 快照的恢复语义（I1/I2：隐藏态不得写 0 等）不得破坏。
- R5 TDD：每个收口点先补「一帧内多次触发只发布一次 / 值不变不写 / 隐藏态不发布 /
  外部事件防抖」的失败测试。

## Acceptance Criteria

- [x] 连续 selection/doc 事务在同一帧内只产生至多一次发布（单测断言调用计数）
- [x] 发布值等值时零 store 写 / 零 setState
- [x] 隐藏 tab（`isActive=false`）不发起 blame / diff / 发布
- [x] `git-changed` 高频爆发下 blame/diff 每个静默窗最多一次拉取（单测）
- [x] IME 组字期间不触发发布与派生请求，settle 后各补一次（既有测试保持绿）
- [x] `pnpm check:quick` 通过
- [x] 手工复测四级台阶的 CPU：用户实机验证中文连续打字 CPU 峰值 **70% → 最高 20%**；
  自动基准（devPerfBench，已按计划移除）对比：`lineTextMutationLayout` 13ms → 2ms、
  `typingLoop.coordsAtPos` 17ms → 5ms、`frameLayout` 14ms → 3ms

## 实现中发现并修复的额外根因（RC5）

定位手段：临时 dev-only 基准（自动 `view.dispatch` / 文本节点改动量强制布局，不依赖真人打字）
逐项二分 —— CSS containment / 字体 / layers / 单列隐藏均无效；**隐藏 `.cm-gutters`**
使强制布局 15ms → 2ms，进一步定位到 CM base theme 的 `.cm-gutter { min-height: 100% }`
在 WKWebView 的 flex 列里触发每次内容重排多遍布局。修复：
`src/styles/components/editor.css` 加 `.cm-editor .cm-gutter { min-height: 0 !important; }`
（列由外层 flex `align-items: stretch` 拉满，外观/点击区不变）；回归守卫
`src/styles/__tests__/gutterLayout.test.ts`。
