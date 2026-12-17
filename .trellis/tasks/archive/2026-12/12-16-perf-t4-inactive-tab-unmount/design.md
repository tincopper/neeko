# T4 Design — 非活动 tab 卸载 + EditorState 缓存

## 现状与约束

- `FileViewer.tsx` 对 `fileTabs` 全量渲染 `FileEditor`，非活动 tab 的容器 `display:none`。
- 现有卸载恢复链路（`FileEditor.compose.test.tsx` A4 已覆盖「卸载后重挂同 tabId 恢复」）：
  - 内容：`useEditorDocSync` 卸载清理 → `syncEditorContent`（非组字期）；重挂 `initialValue` 取 store 快照。
  - 滚动/选区：`useEditorViewSnapshot` 卸载清理 → `setViewSnapshot`；重挂 `useEditorViewRestore` 恢复。
- 缺口：`EditorState`（history/undo、折叠等）随视图销毁丢失。

## 方案

1. **条件渲染**：`FileViewer` 只渲染 `isActive` 的 file tab 的 `FileEditor`（非活动返回 `null`）。
2. **EditorState 缓存模块** `src/features/editor/utils/editorStateCache.ts`：
   - key：`${tabKey} ${tabId}`（`editorStateCacheKey`）；
   - 值：`{ json, contentRevision }`（`json = state.toJSON({ history: historyField })` 提取 undo 栈）；
   - API：`saveEditorState(key, state, contentRevision)` / `peekEditorState(key)`（**非破坏读**，
     适配 StrictMode 双渲染/双挂载）/ `pruneEditorStateCache(keepKeys)` / `clearEditorState` / 测试重置。
   - `EDITOR_STATE_FIELDS`（`{ history: historyField }`）序列化/反序列化共用，键名单一来源。
3. **保存时机**：`useEditorDocSync` 卸载清理（与 `syncEditorContent` 同处，携带当前
   `contentRevision`）。`useEditorViewSnapshot` 只负责 scroll/selection 快照。
4. **恢复时机**：`useEditorDocSync` 读取缓存（`contentRevision` 不一致视为过期 → 弃用走 store
   快照），产出 `initialState` 传给 `<CodeMirror initialState={...} />`，并让 `initialValue`
   对齐缓存文档（否则 `@uiw` 的受控 `value` 同步会把恢复的文档覆盖回去）；`@uiw/react-codemirror`
   在 `EditorState.fromJSON(json, {doc, selection, extensions}, fields)` 里用**当前新扩展** + 历史字段
   init 创建 state，不会复用旧闭包。预览模式卸载时的「initialValue 跟随 store 快照」effect 用
   `seenViewRef` 区分「首次挂载前（不覆盖缓存）」与「视图卸载后（跟随快照）」。
5. **可见性门**：`isActive` prop 继续保留（防御性；卸载后恒为 true）。
6. **风险**：组字中切 tab（blur 提交 composition 的时序）；`EditorState` 字段与 `historyField` id 的
   跨模块一致性（同一 module 实例，fromJSON 传 fields 映射保证）；`@uiw` `initialState` 仅在首次
   create 时生效（重挂正好是新组件实例）。

## 测试

- 单测 `editorStateCache.test.ts`：save/take 一次性、prune、JSON 可往返 history。
- 扩展 `FileEditor.compose.test.tsx`：切换 tab 卸载 → 重挂后 undo 可用；关闭 tab 清缓存。
- 新增 `FileViewer` 行为测试（或 PaneContent 集成测试）：多 tab 只有一个 `.cm-editor`。
