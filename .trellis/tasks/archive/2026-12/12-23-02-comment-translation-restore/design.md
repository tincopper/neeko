# Design：译文缓存恢复

> 跨子任务总设计见父任务 `design.md` §4；本文件记录本子任务落点。

## 1. 视图创建订阅（解决「按钮先挂载、视图后创建」）

`CommentTranslationButton` 在 `EditorHeader` 中先于 `CodeMirror` 挂载；mount effect 时 `editorViewRef.current === null`，不能依赖视图出现后必然重渲（祖先 `React.memo` 可能挡住）。

- 在 `src/features/editor/api/editorViews.ts` 增加轻量生命周期通知：
  ```ts
  type EditorViewListener = (view: EditorView) => void;
  const viewCreatedListeners = new Set<EditorViewListener>();
  export function subscribeEditorViewCreated(listener: EditorViewListener): () => void;
  export function notifyEditorViewCreated(view: EditorView): void;
  ```
  仅做事件通知，不改变 `views` 注册表语义（红线 17：不是资源态镜像）。
- 在 `useEditorViewSnapshot.handleCreateEditor` 末尾（`resetEditorRestored()` 之后）调用 `notifyEditorViewCreated(view)`；只新增 import + 1 行调用（该文件 251 行，低于 300 红线）。
- `useCommentTranslateActions` 在 mount effect：
  1. 若 `editorViewRef.current` 已有视图 → 尝试恢复；
  2. 订阅 `subscribeEditorViewCreated`，仅当 `view === editorViewRef.current` 时触发恢复；
  3. cleanup 退订。
  这样覆盖：首次挂载、预览切回源码重建视图、切 tab 回来重挂载。

## 2. cache-only 恢复流程

- `runCommentTranslation({ cacheOnly: true, ... })`（子任务 1 契约）：
  - 从当前 `view.state.doc.toString()` + `syntaxTree(view.state)` 重新提取/分组/分段；
  - 查 `getSharedCommentCache()` 的 `getMany`；命中段重建 entries；
  - 不调用 `createTauriTurn` / `turn.run`；不产出 pending；`requestedSegments` = 全部可翻段，`translatedSegments` = 命中段，`cacheHits` = 命中数。
- 恢复调用由新 hook `useCommentCacheRestore`（或 `hooks/commentTranslationRestore.ts`）承载，避免 `useCommentTranslateActions.ts` 继续膨胀：
  ```ts
  useCommentCacheRestore({
    editorViewRef,
    enabled: translatable,
    onRestored: (result, source) => void,
    isBusy: () => runningRef.current,
  });
  ```
  - 内部持有 `restoreGenerationRef` / `restoredViewRef`；每个 view 实例只恢复一次（`restoredViewRef.current === view` 跳过；StrictMode 幂等）。
  - 触发前若 `isBusy()` 为真 → 跳过/等下一视图；恢复异步返回时检查：
    - generation 未变（期间未启动 `run`/`runRange`）；
    - `editorViewRef.current === view` 且 `!isViewDestroyed(view)`；
    - `!isBusy()`；
    否则丢弃结果。
  - 恢复不设置 `state.running`（不显示停止/旋转按钮），不阻塞用户点击翻译。
- 与普通翻译的竞争：
  - `useCommentTranslateActions` 每次 `execute`（start/retry/range）自增 `runGenerationRef`；恢复回调捕获开始时的 generation，结果回来若 generation 已变则丢弃。
  - 若恢复先完成、随后用户 `start()`：start 正常渐进执行（缓存命中立即显示，缺失段请求模型），无重复模型请求。
  - 若 `start()` 先开始：恢复被跳过或结果被丢弃，不会覆盖 pending/译文。
  - `autoWarm`：保持 `CommentTranslationButton` 现有 effect（`lastWarmedFileRef`）；即使恢复与 `start` 同时触发，缓存命中不产生模型请求，且 generation 守卫防止覆盖。

## 3. 结果应用与状态恢复

- 恢复结果 `entries.length > 0` 时：`push(modeRef.current, result.entries)`；`lastSourceRef.current = source`（source 取自当前 view doc），避免 content 同步误触发清空。
- 恢复状态统计与 `run` 结束口径一致：
  - `total = result.requestedSegments`
  - `done = result.translatedSegments`
  - `failed = result.entries.filter(e => e.reason !== undefined && !e.pending).length`
  - `cacheHits = result.cacheHits`
  - `codeSegments = result.skipped.codeSegments`
  - `skippedGroups = Object.values(result.skipped.byKind).reduce((a, b) => a + b, 0)`
- 部分命中：`done < total`；按钮 `hasResult = total > 0 && done > 0` 仍显示已有译文，点击后 `start()` 只请求缺失段。
- 若恢复结果为空（无缓存命中）：不清空现有 entries（新视图本来为空；若未来有已有 entries 的复用场景，宁可不覆盖）。
- 内容变化语义不变：现有 content-change effect 仍在内容变化时清空译文；切 tab/重开后由 cache-only 恢复未变段（address 内容寻址天然跳过已变段）。

## 4. 测试计划

- `useCommentTranslation.test.ts`（或恢复专用测试文件）：
  - `cacheOnly` 预填缓存：零 turn 调用、entries 命中、计数正确、不产生 pending；
  - 预填缓存中部分段缺失：只返回命中段，`translatedSegments < requestedSegments`。
- `useCommentTranslateActions.test.ts`：
  - 首次翻译 → unmount → 新建 EditorView + 重挂载 hook + `notifyEditorViewCreated` → entries 恢复、`runMock` 不再调用、state 统计恢复；
  - 视图晚于 hook 创建：ref 初始 null → 创建 view 赋值 → `notifyEditorViewCreated(view)` → 恢复；
  - 恢复在途时调用 `start()` → 恢复结果被 generation 丢弃；
  - 卸载后迟到恢复结果丢弃（不 dispatch 到已销毁视图）；
  - 修改注释后重新打开：旧段不显示、未变段显示；
  - StrictMode 双挂载/重复通知只恢复一次（或幂等）。
- `editorViews` 生命周期测试：订阅/通知/退订/多监听。
- `useEditorViewSnapshot` 接线：`handleCreateEditor` 调用 `notifyEditorViewCreated`（单测 mock 或静态断言）。

## 5. 风险与取舍

- 不持久化 entries：恢复依赖段级缓存重新分组，若未来缓存未命中（如 profile 版本升级）则恢复为空，符合「规则升级后旧译文不显示」的既有契约。
- 恢复为异步（SQLite IPC）；在极快点击 start 时可能被丢弃，用户仍可通过 start 的渐进缓存命中立即看到译文，不产生额外模型请求。
- 订阅放在 `editorViews` 而非新增全局事件总线；注意 `registerEditorView` 在 Rename 重绑时也会调用，但通知只在 `handleCreateEditor` 发出，避免误触发恢复。
