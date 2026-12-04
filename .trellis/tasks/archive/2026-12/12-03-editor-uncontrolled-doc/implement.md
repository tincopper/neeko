# C2 实施计划

前置：C1 已完成；改前 Read `src/AGENTS.md`；`trellis-before-dev` 载入 frontend spec。

## 有序清单（每步 TDD：Red → Green → Refactor）

1. **基线录制**：dev 模式录 2000+ 行文件连续输入的 Performance profile，记录单键耗时 → `research/perf-before.md`。
2. **store 契约**（`src/shared/types/tab.ts`、editorStore）
   - Red：`updateTab` 带 content → revision+1；`syncEditorContent` 不递增且按 `savedContent` 计算 isDirty；
     撤销回原样 → isDirty false；`markEditorDirty` 只做 false→true。
   - Green：实现；所有创建 FileTabData 的位置补 `savedContent` / `contentRevision: 0`（tsc 驱动找全）。
3. **保存基线**：`saveFile` / `saveDirtyFiles.ts:84` / reload / refresh 设置 `savedContent`；补测试。
4. **flush 注册表**（`editorViews.ts`）：`registerEditorFlush` / `flushEditor` / `flushAllEditors` + 单测。
5. **`useEditorDocSync`**：防抖回写、首次脏翻转、卸载回写、ExternalChange 不回环、revision→value 快照。
   测试用真实 `EditorView`（jsdom）dispatch 事务，fake timers 推进 300ms。
6. **接线**：`FileEditor` / `FileEditorView` 改用快照 value、去掉 onChange；删除 `handleEditorChange`、
   `updateTabContent`（:141-157）及 `onContentChange` 透传链。
7. **保存 / 关闭 / 运行前置**：读内容前 flush；Ctrl+S 窗口内保存测试。
8. **预览切换前 flush**。
9. **复核**：`rg "content\.content"` 全部消费点逐一确认读的是快照且时机正确；`rg "onContentChange"` 清零。
10. **前后对比**：重录 profile → `research/perf-after.md`。

## 验证命令

- 红绿观察：`pnpm vitest related <file>`（单文件）。
- 收尾一次：`pnpm check:quick`。

## 风险文件 / 回滚点

- `src/shared/types/tab.ts`、editorStore：契约变化面最大 —— 第 2 步独立可回滚。
- `useFileViewTabOps.ts`、`saveDirtyFiles.ts`、`closeTab.ts`：保存/关闭链路，第 7 步后手测：
  改→切 tab→切回→保存；改→关闭→确认；改→外部修改→重载/保留。
