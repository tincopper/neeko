# Implement：选区注释翻译

## 顺序

1. **Red：控制器范围过滤与注册表**
   - 在 `useCommentTranslation.test.ts` 补 `rangeLines` 只处理相交组、选区外 previous entries 保留、零相交组零 prompt（若子任务 1 未覆盖）；
   - 新增 `commentTranslationControllerRegistry.test.ts`（匹配/分屏/注销/晚绑定）；确认变红。
2. **Green：注册表与 `runRange`**
   - 新增 `hooks/commentTranslationControllerRegistry.ts`；
   - `useCommentTranslateActions.ts` 增加 `runRange`、`isRunning`（`runningRef` 同步守卫）、注册 effect（每次提交重注册）。
3. **Red/Green：选区控制器**
   - 扩展 `useSelectionAiController` 测试（无选区/无 view/不支持/运行中/成功清理/零注释通知）；
   - `useFileEditorState` 参数增加 `editorViewRef` 并传给 `useSelectionAiController`；`FileEditor.tsx` 调用行改为传入 `editorViewRef`（不增行）；
   - 实现 `onTranslateSelection` 并加入 `SelectionAiPanelBinding` memo 与依赖。
4. **Red/Green：UI 入口**
   - 扩展 `SelectionAiTrigger.test.tsx`、`SelectionAiPanel.test.tsx`、`SelectionToolbar.test.tsx` 覆盖门控/点击/busy/错误/通知；
   - 实现胶囊与面板「翻译」按钮、`SelectionToolbar` 透传；
   - `FileEditorView.tsx` 计算并传入 `canTranslateSelection`。
5. **端到端与验证**
   - 增加真实 `EditorView` + registry + hook 的选区翻译端到端用例（pending → 译文、选区外保留、零注释零 prompt）；
   - 运行 selection-ai/editor 相关单测与 `entryWiring`；确认 `FileEditor.tsx` 行数未增、无裸定时器、无译文进 extensions 依赖。
   - 同步 `.trellis/spec/frontend/comment-translation.md` 选区翻译契约；子任务收尾按项目流程跑一次 `pnpm check:quick`。

## 风险点

- `FileEditor.tsx` 当前正好 300 行：只允许改现有调用行（加 `editorViewRef`），不得新增行；prettier 若折行需调整写法（如把参数放进已有对象/行内）或提前提取，确保组件体积护栏绿。
- `finishDispatch` 清理后异步通知仍要正确触发；卸载/切换 tab 后迟到结果不要操作已卸载组件（用 store `notify` 即可，不经组件 state）。
- 注册表按 `EditorView` 匹配；分屏/多 tab 不串；注册 effect 每次提交重注册时 cleanup 必须移除旧项。
- 不支持/只读/预览门控不能漏：漏了会出现「点了没反应」或对不支持文件发请求。
- 不修改 `SelectionAiQuickAction`/`EditorAction` 联合，不把翻译当作 AI 派发。
