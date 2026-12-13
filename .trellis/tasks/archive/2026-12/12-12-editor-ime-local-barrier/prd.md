# 编辑器本地 IME composition barrier

## Goal

让 CodeMirror 文件编辑器在 IME 组字期间只处理本地临时文本，不做全文快照回写；保存、关闭确认、运行前置保存和预览/翻译切换等待最终组合事务后读取最终文本。

## Scope

- 新增按 `EditorView` 归属的 composition gate，使用 CodeMirror public `compositionStarted`/`composing` 与 `input.type.compose` 事务；不复制文本、不阻止正常 IME 事件。
- 改 `useEditorDocSync` 的 300ms 回写 scheduler：组字期间只记 pending；最终提交后最多安排一次原有回写。
- 将 editor flush / 保存前读取改为可等待 composition settle 的契约，覆盖 Ctrl+S、Save As、关闭确认、run preflight、preview/translation 切换和 view cleanup。
- 保持 `savedContent`、`contentRevision`、`commitSavedContent` 和保存期间并发语义。

## Acceptance Criteria

- [x] 真实 `EditorView` 测试覆盖 start、多次 compose、跨 300ms 停顿、end/final transaction：组字期间 `doc.toString()` 和 store 内容回写次数为 0，最终文本只回写一次。
  证据：`src/features/editor/api/__tests__/editorComposition.test.ts`、`useEditorDocSync.test.ts`「组字期间不序列化、不回写」。
- [x] 组字期间触发保存/关闭/运行前置保存/预览切换时，读取到的是最终提交文本；view 销毁、重复保存、取消/过时代际不会把旧结果写回。
  证据：`editorFlush.test.ts`（settle 后二次回写、卸载后不写）、`saveDirtyFiles.test.ts`（组字中保存最终落盘）、`useFileEditorCallbacks.test.ts`（组字中切预览挂起）、`useEditorDocSync.test.ts`（保存等待最终文本）。
- [x] 首次 dirty 标记仍即时生效，但不携带文本；普通 ASCII、撤销、外部写入、既有保存并发测试继续通过。
- [x] 不调用 `preventDefault()`，`imeSpaceGuard` 行为保持不变；终端输入没有新增 editor composition 状态机。

## Implementation notes（2026-12-12）

- gate 按 `EditorView` 归入 WeakMap，只存 `pendingEnd` / `tail` / waiters / callbacks；不复制组合文本，不改写 composition 事件。
- 事件顺序按锁定 `@codemirror/view@6.43.11` 实测：插件 `eventObservers` 先于内建 observer，settle 用「Promise 后再 RAF + 公开状态复查」，并补 250ms 兜底轮询，避免漏发 `compositionend` 时保存永久挂起。
- 订阅者在 gate 尚未创建时先挂起、插件创建时接管（reconfigure / HMR 顺序安全）。
- 保存、关闭确认、运行前置保存、预览切换统一走 `editorFlush` 的可等待契约；`flushEditorThen` 让「是否组字」只问注册表，消费方不再拿裸视图二次判定。
- 组字中卸载不写临时文本（显式关闭/丢弃语义）；保留内容的切换在动作边界 await settle。

## Follow-up（2026-12-12 实机复测仍卡）

用户实机反馈：拼音字显示滞后、候选列表晚于英文字符出现。定位到仍未门控的每事务同步工作：

- `useEditorViewSnapshot` 的 update listener 每个 `docChanged` 读 `scrollDOM.scrollTop`
  （强制同步布局）并写全局 `cursorPosition`（状态栏 + 全部 editorStore 订阅者）；
  选区变化还会 `coordsAtPos`。
- `setCursorPosition` 每次新建对象，位置相同也通知订阅者。

修法：抽 `hooks/viewStatePublisher.ts`，组字事务只记 pending、settle 后一次发布；
`setCursorPosition` 等值短路。测试 `useEditorViewSnapshot.composition.test.ts`（含变异验证）。
提交：`cf873d31`。

## Dependency notes

- The patch must use `view.compositionStarted` / `view.composing` to skip only the composing workspace file; it must leave that file's `plugin.unsyncedChanges`, `file.doc`, and version untouched.
- LSP 子任务负责 settle 后的最终同步和零丢失测试；本子任务提供 per-view composition 生命周期 API。patch 不得使用全局 composition 单槽、丢弃 changes 或阻塞同一 client 的其他文件。

