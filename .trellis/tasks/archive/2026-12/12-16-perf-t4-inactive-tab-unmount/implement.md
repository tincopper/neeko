# T4 Implement

1. 新增 `src/features/editor/utils/editorStateCache.ts` + 单测（先红）。
2. `useEditorDocSync`：`initialValue` 初始化读取缓存生成 `initialState`（无缓存时保持现状）。
3. `useEditorViewSnapshot`：卸载清理保存 `view.state`；确保顺序早于 ref 置空。
4. `FileViewer`：只渲染活动 tab；`useEffect` prune 已关闭 tab 的缓存。
5. 扩展测试：`FileEditor.compose.test.tsx`（undo 恢复）、新建 FileViewer 挂载数量测试。
6. 跑 `npx vitest run src/features/editor` + `pnpm check:quick`；手工验证多 tab 切换/undo/滚动/内存。

验证命令：`npx vitest run src/features/editor` · `pnpm check:quick`
回滚点：条件渲染 + 缓存模块均为独立文件，可单独 revert。
