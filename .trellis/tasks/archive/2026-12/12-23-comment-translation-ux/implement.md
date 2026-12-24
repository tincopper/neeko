# Implement：注释翻译体验优化（父任务集成计划）

父任务不直接实施产品代码；各子任务各自完成 Red → Green → Refactor、测试与收尾。执行顺序与集成检查如下。

## 执行顺序

1. **子任务 1 `12-23-01-comment-translation-progressive`（先行，基础契约）**
   - 先写引擎/控制器/渲染 Red 测试（增量 outcome、按组凑批、pending 装饰、abort 清理、strict 重试只出最终结果）。
   - 实现 `translateSegments` 增量产出与按组凑批；`runCommentTranslation` 的 `onUpdate`/`cacheOnly`/`rangeLines` 骨架与 pending 聚合；`CommentTranslationEntry.pending` + `CommentDecoration.pending`；`PendingWidget` + CSS 动画；hook 增量 `push` 与停止清理。
   - 验证：`pnpm vitest run src/features/editor/comment/__tests__/translateSegments.test.ts src/features/editor/comment/__tests__/useCommentTranslation.test.ts src/features/editor/comment/__tests__/commentDecorations.test.ts src/features/editor/comment/__tests__/commentView.test.ts src/features/editor/hooks/__tests__/useCommentTranslateActions.test.ts`。
   - 完成后归档/或保持为后续子任务前置（按 Trellis 子任务流程推进）。

2. **子任务 2 `12-23-02-comment-translation-restore`（依赖 1 的 `cacheOnly` 与渐进入口）**
   - 先写 Red：视图就绪订阅、cache-only 恢复零 turn 调用、统计恢复、迟到结果丢弃、内容变化后只恢复未变段。
   - 实现 `editorViews` 视图创建订阅 + `handleCreateEditor` 通知（`useEditorViewSnapshot` 只加调用）；`useCommentTranslateActions` 的 `restoreFromCache()`、generation 守卫、`lastSourceRef` 对齐；`cacheOnly` 引擎路径。
   - 验证：相关 `useCommentTranslation` / `useCommentTranslateActions` / `editorViews` / `useEditorViewSnapshot` 单测。

3. **子任务 3 `12-23-03-comment-translation-diagnostics`（依赖 1 的增量结果/失败事件）**
   - 先写 Red：引擎失败详情含 rawResponse/attempts、controller failures 含 groupKey/行范围/原文、diagnostics 格式化与日志条件、对话框展示与复制。
   - 实现 `FailureDetail`/`CommentFailureDetail`、raw 截断、`commentTranslationDiagnostics.ts`、hook 记录与日志、`CommentTranslationFailureDialog.tsx`、按钮失败指示与入口 wiring 更新。
   - 验证：`translateSegments.test.ts`、`useCommentTranslation.test.ts`、新增 diagnostics/对话框测试、`CommentTranslationButton.test.tsx`、`entryWiring.test.ts`。

4. **子任务 4 `12-23-04-comment-translation-selection`（依赖 1 的作用域合并与加载动画）**
   - 先写 Red：`rangeLines` 过滤与 scoped 合并、controller registry 匹配/退订、`useSelectionAiController` 的 `onTranslateSelection` 行为、选区工具条/面板入口与门控/错误态。
   - 实现 `commentTranslationControllerRegistry.ts`、`useCommentTranslateActions.runRange` 注册、`useSelectionAiController` 注入 `editorViewRef` 与 binding 方法、`SelectionToolbar`/`SelectionAiTrigger`/`SelectionAiPanel` 翻译入口、`FileEditorView` 门控 prop（不增加 `FileEditor` 行数）。
   - 验证：`useCommentTranslation.test.ts`、新增/扩展 selection-ai 组件与控制器测试、真实 EditorView 端到端选区翻译用例、`entryWiring.test.ts`。

## 父任务集成检查（全部子任务完成后）

1. 核对四个子任务 PRD 的 AC 与测试证据，逐条确认；确认未完成的真机手测项如实记录。
2. 跨子任务契约核对：
   - `CommentTranslationEntry.pending` 只在 run 内存在，结束/停止/选区合并后不残留；
   - `cacheOnly` 不调用 `createTauriTurn`/`turn.run`；恢复与 `start`/`runRange` 无竞争覆盖；
   - 失败详情来自引擎 `failureKinds` 明确标注，不从 reason 文本反推；transport 通知与 validation chip 行为不变；
   - 选区翻译只作用于相交组，选区外 entries 保留；无注释选区零 prompt；入口在只读/不支持文件隐藏。
3. 静态护栏与性能/体积检查：
   - `pnpm vitest run src/features/editor/comment/__tests__/entryWiring.test.ts src/features/editor/comment/__tests__/editorWiring.test.ts src/features/editor/comment/__tests__/stylesWiring.test.ts src/features/editor/comment/__tests__/singleSourceGuards.test.ts`；
   - 检查 `FileEditor.tsx` 仍为 300 行、无新增裸定时器、无译文接入 `extensions` 依赖；
   - 不新增 Rust 命令/capability/持久化 namespace。
4. 同步 spec：更新 `.trellis/spec/frontend/comment-translation.md`（渐进产出、pending 动画、cache-only 恢复与视图就绪订阅、失败诊断契约、选区翻译范围/合并），必要时补充踩坑表与单源清单。
5. 收尾：只跑一次 `pnpm check:quick`；确认无代码提交（按项目规范不主动提交代码）；归档子任务与父任务（bookkeeping 由后续流程处理）。

## 验证命令（按需单文件观察，不提前跑全量）

```bash
# 纯函数 / hook / 渲染单测（各子任务按相关文件运行）
pnpm vitest run src/features/editor/comment/__tests__/
pnpm vitest run src/features/editor/hooks/__tests__/useCommentTranslateActions.test.ts
pnpm vitest run src/features/editor/components/__tests__/CommentTranslationButton.test.tsx
pnpm vitest run src/features/editor/components/__tests__/SelectionToolbar.test.tsx
pnpm vitest run src/features/editor/components/selection-ai/__tests__/

# 收尾唯一门禁（只在全部改动完成后跑一次）
pnpm check:quick
```

## Review gates / 回滚点

- 子任务 1 的增量/作用域契约是其余三个子任务的基础；若实现中发现 `mergeCommentEntries` 语义或按组凑批无法兼容现有测试，先回退到「token 批 + 组级 settled」方案并更新父 design/PRD，再继续后续子任务。
- 恢复功能若与视图生命周期/`autoWarm` 产生竞态，优先保证「不重复请求、不覆盖新结果」，必要时将恢复限制为视图创建后空闲时执行；不要引入 entries 持久化副本。
- 失败诊断 UI 若导致 `CommentTranslationButton`/`EditorHeader` 体积护栏变红，将对话框与失败指示拆为独立组件/hook，不增加 `FileEditor` 行数。
- 选区翻译若需要修改 `FileEditor.tsx` 增加行，改为通过 `useFileEditorState` 参数透传 `editorViewRef`（保持单行调用）或调整接线位置，保持组件 ratchet 绿。
- 任一子任务完成后若发现跨子任务接口变更，先更新父 `design.md` 与相关子任务 `prd.md`/`implement.md`，再继续实现。
