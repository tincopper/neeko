# Implement：译文缓存恢复

## 顺序

1. **Red：cacheOnly 控制器**
   - 在 `useCommentTranslation.test.ts` 补 `cacheOnly` 零 turn 调用、命中 entries/计数、部分命中用例；确认变红。
2. **Green：cacheOnly**
   - 确认子任务 1 的 `cacheOnly` 路径覆盖 `turn` 缺省与统计口径；必要时修正引擎/控制器。
3. **Red：视图创建订阅与恢复**
   - 新增 `editorViews` 生命周期测试；在 `useCommentTranslateActions.test.ts` 补首次挂载恢复、视图晚创建恢复、卸载后迟到丢弃、`start` 竞争丢弃、内容变化后只恢复未变段用例；确认变红。
4. **Green：订阅与恢复接线**
   - `api/editorViews.ts` 增加 `subscribeEditorViewCreated` / `notifyEditorViewCreated`；
   - `useEditorViewSnapshot.handleCreateEditor` 末尾调用通知（只加 import + 1 行）；
   - 新增 `hooks/useCommentCacheRestore.ts`（或等价 helper）实现视图就绪订阅、generation/视图存活守卫、结果应用；
   - `useCommentTranslateActions.ts` 接入 `restoreFromCache`/恢复 hook，维护 `runGenerationRef`、`lastSourceRef` 与统计状态；确保恢复不设置 `running`。
5. **验证与收尾**
   - 运行相关单测（`useCommentTranslation.test.ts`、`useCommentTranslateActions.test.ts`、`editorViews` 测试、`useEditorViewSnapshot` 测试）；确认既有渐进/入口测试不回归。
   - 同步 `.trellis/spec/frontend/comment-translation.md` 中恢复契约；子任务收尾按项目流程执行一次 `pnpm check:quick`。

## 风险点

- 恢复结果必须校验 generation、当前 view 引用与 `isViewDestroyed`；任一不满足直接丢弃，不 dispatch。
- 恢复不得调用 `createTauriTurn` 或 `turn.run`（测试 mock 断言零调用）。
- 不把 entries 写入任何持久化存储；不新增 namespace/Rust 命令。
- 注意 `useCommentTranslateActions.ts` 体积：恢复编排放新文件，避免继续膨胀。
- 视图通知只在 `handleCreateEditor` 发出；不要挂到 `registerEditorView`（Rename 重绑会误触发）。
