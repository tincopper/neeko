# Implement：失败诊断详情

## 顺序

1. **Red：纯函数/类型**
   - 新增 `comment/__tests__/failureDetails.test.ts` 覆盖截断边界与标记；确认变红。
2. **Green：failureDetails**
   - 新增 `comment/failureDetails.ts`（`FailureKind`、`FailureDetail`、`CommentFailureDetail`、截断函数）；`translateSegments.ts` re-export `FailureKind`。
3. **Red/Green：引擎**
   - `translateSegments.test.ts` 补 validation/transport/strict 重试的 failures 字段用例；
   - 实现 `failures` 收集、raw 截断、attempts、错误 stack；接受时清理失败记录；outcome 携带诊断字段。
4. **Red/Green：控制器**
   - `useCommentTranslation.test.ts` 补 failures 映射 groupKey/行范围/原文；
   - 控制器结果增加 `failures`，保持旧字段不变。
5. **Red/Green：诊断模块与 hook**
   - 新增 `hooks/__tests__/commentTranslationDiagnostics.test.ts`（build/format/log 条件）；
   - 新增 `hooks/commentTranslationDiagnostics.ts`；`useCommentTranslateActions` state 增加 `failures/failureReport`，run 结束生成并记录日志，开始时清空。
6. **Red/Green：UI**
   - 新增 `components/__tests__/CommentTranslationFailureDialog.test.tsx`；实现 `CommentTranslationFailureDialog.tsx`（Dialog + 复制反馈）；
   - 更新 `CommentTranslationButton.test.tsx`（失败入口/打开对话框/无失败与运行中隐藏）并实现按钮旁失败指示与对话框渲染。
7. **验证与收尾**
   - 运行相关单测；确认 `commentTranslationFailures.test.ts`、`commentView.test.ts`、`entryWiring.test.ts` 不回归；同步 `.trellis/spec/frontend/comment-translation.md` 诊断契约；子任务收尾按项目流程跑一次 `pnpm check:quick`。

## 风险点

- 失败详情必须来自引擎明确标注，不得从 reason 字符串反推类型；保持 `failureKinds` 与详情 kind 一致。
- strict 重试成功必须清除 failure 记录，不能留下幽灵失败；重试仍失败 attempts=2 且 raw 与 reason 同源。
- 复制使用 `navigator.clipboard.writeText` 需处理失败反馈；jsdom 测试需 mock。
- `CommentTranslationButton` 体积/现有测试：失败入口不改变主按钮语义；必要时抽子组件控制行数。
- 不新增持久化/Rust 命令；rawResponse 截断避免大对象进 UI/日志。
