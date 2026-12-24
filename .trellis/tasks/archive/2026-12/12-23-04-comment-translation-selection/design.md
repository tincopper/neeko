# Design：选区注释翻译

> 跨子任务总设计见父任务 `design.md` §6；本文件记录本子任务落点。

## 1. 控制器注册表（单一翻译状态机）

选区工具条与头部按钮必须共享同一个 `useCommentTranslateActions` 实例（配置/agent/model 解析、running/abort/entries 状态都只有一份）。

新文件 `src/features/editor/hooks/commentTranslationControllerRegistry.ts`（与 `commentRetryBridge` 同模式）：

```ts
export interface CommentTranslationController {
  supported: boolean;
  isRunning: () => boolean;
  translateRange(range: { startLine: number; endLine: number }): Promise<CommentTranslationResult | null>;
}

export interface ControllerTargetRef {
  readonly current: EditorView | null;
}

export function registerCommentTranslationController(
  target: ControllerTargetRef,
  controller: CommentTranslationController,
): () => void;
export function commentTranslationControllerFor(
  view: EditorView | null,
): CommentTranslationController | undefined;
```

- 注册表存 `{target, controller}`；匹配用 `target.current === view`（分屏多编辑器不串）。
- 存 `{current}` 引用而不是视图：视图由子组件创建，注册时可能为 `null`（沿用 retry bridge 的晚绑定教训）。
- `useCommentTranslateActions` 内用 `useEffect(() => registerCommentTranslationController(editorViewRef, { supported: translatable, isRunning: () => runningRef.current, translateRange: (range) => runRange(range) }))`（无依赖数组，每次提交重注册最新闭包，cleanup 自动注销）。
- `runRange(range)` 调 `execute({ rangeLines: range })`，返回 `CommentTranslationResult | null`；`runningRef` 守卫保证并发调用返回 `null`。

## 2. 选区控制器接线

- `useFileEditorState` 参数增加 `editorViewRef`（`FileEditor` 的调用改一行、保持 300 行红线不变；该行长度可控，若 prettier 折行需调整写法/提取，不能增行）。
- `useFileEditorState` 把 `editorViewRef` 传给 `useSelectionAiController({ tab, projectPath, editorViewRef })`（调用行保持单行）。
- `SelectionAiPanelBinding` 增加：
  ```ts
  onTranslateSelection: () => Promise<DispatchSelectionAiResult>;
  ```
- `useSelectionAiController` 实现 `translateSelection`（`useCallback`，依赖 `selectionLines`、`editorViewRef`、`finishDispatch`）：
  1. 无 `selectionLines` → `{ok:false, error:'当前没有选中代码'}`；
  2. 无 view → `{ok:false, error:'编辑器尚未就绪'}`；
  3. `controllerFor(view)` 不存在或 `!supported` → `{ok:false, error:'当前文件不支持注释翻译'}`；
  4. `controller.isRunning()` → `{ok:false, error:'翻译正在进行中'}`；
  5. 调 `const promise = controller.translateRange(selectionLines)`；**立即** `finishDispatch()`（清选区/关面板/关工具条）并返回 `{ok:true}`（点击即关，编辑器内展示 pending 动画）；
  6. 异步观察结果：`void promise.then((result) => { if (!result || result.requestedSegments === 0) notify('选区没有可翻译的注释', 'error'); }).catch(...)`；`result === null` 可能是竞争到运行中 → `notify('翻译正在进行中', 'error')`。
     - 说明：`requestedSegments === 0` 需等控制器扫描完注释组/缓存读取后才知道，故用通知反馈；同步可判定的错误（无选区/不支持/运行中）由面板内联展示。
  7. 成功后工具条已关闭；编辑器视图保持选中或按现有清理语义（`finishDispatch` 清 state，不主动清 EditorView 选区；`editorViewRef.current?.focus()` 让键盘回到编辑器）。
- 注意 `finishDispatch` 在 `useSelectionAiController` 中已有（清 `selectionLines` / `toolbarPos` / `aiPanelOpen`），复用它不另写清理。

## 3. 范围过滤与合并（控制器侧）

子任务 1 已提供 `rangeLines`：
- 组相交判据：`group.startLine <= rangeLines.endLine && group.endLine >= rangeLines.startLine`；不相交组在组循环入口跳过（不分类/不送 prompt/不产生 entry）。
- scoped 合并：`mergeCommentEntries(previousEntries, currentEntries, scopeGroupKeys)` 保留选区外 previous entries；pending 与最终 entries 都按此合并推送。
- 选区无相交注释组 → `requestedSegments === 0`、零 prompt、零模型调用；`useSelectionAiController` 收到后通知。
- 缓存/去重/校验/strict 重试仍由引擎统一处理；选区翻译的段写入现有持久化缓存。

## 4. UI 入口

### `SelectionAiTrigger.tsx`（胶囊）

- Props 增加 `onTranslateSelection: () => Promise<SelectionAiResult>`、`canTranslateSelection: boolean`。
- `canTranslateSelection` 为 true 时在 `Ask AI` 与 `Copy` 之间渲染翻译按钮（`Languages` 图标 + 文案「翻译」/`title="翻译选区内注释"`，`aria-label="翻译选区内注释"`）。
- 点击调用 `onTranslateSelection`；若返回 `{ok:false,error}` 通过 `notify(error, 'error')`（或由 `SelectionToolbar` 包装）提示；异步进行中禁用防重复点击（组件本地 `busy` state，promise 返回后释放；由于 `translateSelection` 立即返回，busy 极短）。

### `SelectionAiPanel.tsx`（展开面板）

- Props 增加 `onTranslateSelection`、`canTranslateSelection`。
- 快捷动作行在 `Explain/Review/Fix` 旁增加「翻译」按钮（与 AI 动作用分隔线区分），`disabled={busy || !canTranslateSelection}`；点击复用 `runQuickAction` 风格：setBusy(true) → await onTranslateSelection → 失败 `setError(result.error)`，成功由宿主关闭面板。
- 现有 `runQuickAction` 类型限定 `SelectionAiQuickAction`；翻译动作单独 `runTranslateSelection` callback，不改 `SelectionAiQuickAction` 联合（不污染 AI 派发类型）。
- `SelectionToolbar.tsx` 透传 `onTranslateSelection` / `canTranslateSelection` 给胶囊与面板；`SelectionToolbarProps` 增加对应字段。

### `FileEditorView.tsx` 门控

- 计算 `canTranslateSelection = canEdit && !showPreview && isTranslatableCommentFile(tab.filePath)`（import `isTranslatableCommentFile`；`showPreview` 已存在；`FileEditorView` 260 行，加几行 <300）。
- 通过 `SelectionToolbar` 新 props 传入（`{...selectionAi}` 已含 `onTranslateSelection`，只需显式传 `canTranslateSelection`）。

## 5. 测试计划

- `commentTranslationControllerRegistry.test.ts`（node）：注册/匹配/分屏隔离/注销/晚绑定 `{current}` 引用。
- `useSelectionAiController.test.ts`（新/扩展）：无选区/无 view/不支持/运行中同步错误；成功调用 controller.translateRange 并清选区关面板；`requestedSegments=0` 通知；`translateRange` 返回 null 通知。
- `useCommentTranslation.test.ts`：`rangeLines` 只处理相交组、选区外 previous entries 保留、无相交组零 prompt（子任务 1 已覆盖基础，此处补端到端）。
- `SelectionToolbar.test.tsx` / `SelectionAiTrigger.test.tsx` / `SelectionAiPanel.test.tsx`：
  - 门控 false 不渲染翻译按钮；true 渲染；
  - 胶囊点击调用 `onTranslateSelection`，失败通知；面板点击调用、busy 禁用、失败内联错误；
  - 现有 Ask/Explain/Review/Fix/复制/Esc 用例不回归。
- 端到端（真实 `EditorView` + `useCommentTranslateActions` + registry）：选区翻译触发 pending 动画 → 译文；选区外已有译文保留；无注释选区零 prompt 并通知。
- `entryWiring.test.ts` / `FileEditorView` 相关测试：保持 `commentTranslation` 入口断言，新增选区入口接线静态断言（可选）；确保 `FileEditor.tsx` 行数不变。

## 6. 风险与取舍

- **共享状态**：注册表避免第二份 hook/配置解析；分屏按 view 匹配。
- **立即关闭工具条**：点击翻译立即清选区/关面板，让用户看到编辑器内加载动画；无注释等延迟错误用通知反馈（面板仅内联同步错误）。
- **组件体积**：`FileEditor.tsx` 只改一行 `useFileEditorState` 调用参数；`FileEditorView` 加少量门控行；`SelectionAiPanel`/`SelectionToolbar` 新增 props/回调，注意行数红线，必要时抽小组件/helper。
- **`useCommentTranslateActions` 守卫**：`runningRef` 同步置位，`translateRange` 在运行中返回 `null`；`isRunning` 供同步判断。
- 不修改 AI 派发目标/消息构造，不把翻译动作发给 agent。
