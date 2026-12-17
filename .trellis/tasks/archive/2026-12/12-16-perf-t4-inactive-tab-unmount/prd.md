# T4 非活动 tab 不常驻 EditorView

> 父任务：`.trellis/tasks/12-16-perf-main-thread-audit`（常驻开销 O(tabs) → O(1)）
> 用户已确认：保留每 tab 的 `EditorState`（undo 历史等），可接受少量内存代价。

## Goal

`FileViewer` 目前让所有 file tab 的 CodeMirror `EditorView` 常驻（非活动 tab 仅
`display:none`）：每个 tab 仍持有 DOM、扩展世界、事件/计时器/订阅，且必须靠每个 hook
各自传 `isActive` 做可见性门。改为**只挂载活动 tab 的 EditorView**，切走时销毁视图并把
`EditorState`（含 undo 历史）与视图快照（scrollTop/selection）缓存下来；切回重建并恢复。
把常驻开销从 O(tabs) 降到 O(1)，并把「隐藏 tab 不干活」从逐层透传变成结构上不存在。

## Requirements

- R1 非活动 file tab 不持有 `EditorView` 实例 / CM DOM；切回时重建并恢复：
  - 文档内容（含未保存改动）来自 store 快照（`useEditorDocSync` 卸载清理同步）；
  - scrollTop / selection 复用 `editorViewState` + `useEditorViewRestore` + `useNavigateGoal` 契约；
  - **undo/redo 历史**：通过缓存 `EditorState.toJSON({ history: historyField })` 并在重建时
    以 `initialState={{ json, fields: { history: historyField } }}` 注入（@uiw/react-codemirror 支持）。
- R2 非活动期间不保留 CM 相关订阅/计时器（blame/git-change/hierarchy/LSP 同步等随视图卸载停止）；
  LSP didOpen/didClose 归属按现有 `acquireLspPlugin` 语义保持（不新增连接泄漏）。
- R3 跨 tab 切换不丢现场：未保存内容、选区、滚动位置、导航目标、诊断/译文推送；IME 组字中切 tab
  不丢已上屏内容（切换由点击/快捷键触发，blur 会先 commit composition；需补测试/手工验证）。
- R4 清理：关闭 tab 时清掉该 tab 的 EditorState 缓存（避免 Map 泄漏）；隐藏/卸载路径的可见性门
  保留作为防御（不再依赖它做性能）。
- R5 TDD：新增/更新单测覆盖：非活动 tab 无 `.cm-editor`、切回内容与选区/滚动恢复、undo 保留、
  关闭 tab 清缓存、切换时无后台 dispatch/拉取。

## Acceptance Criteria

- [x] 非活动 tab 不挂载 FileEditor（单测 `FileViewer.tabs.test.tsx`：只渲染活动 tab；仅活动 tab 持有 EditorView）
- [x] 切回 tab：内容 / scrollTop / selection / undo 栈保持（单测：`FileEditor.compose.test.tsx` A4 + 新增 undo 往返、`editorStateCache.test.ts` history JSON 往返）
- [x] 关闭 tab：EditorState 缓存被清理（单测 `FileViewer.tabs.test.tsx` prune）
- [x] 现有 FileEditor / 视图恢复 / LSP 生命周期测试保持绿；`pnpm check:quick` 47 护栏通过
- [x] 手工：用户实机确认多 tab 切换现场/undo 正常、CPU ~20%，功能正常（2026-12-17）
