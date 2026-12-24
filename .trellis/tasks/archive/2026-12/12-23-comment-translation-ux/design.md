# Design：注释翻译体验优化（渐进、恢复、诊断、选区）

> 父任务设计。子任务各自的 `design.md` 记录本侧细化；本文件固化跨子任务契约与落点。

## 1. 现状与根因（已核实）

| 现象 | 根因 | 落点 |
| --- | --- | --- |
| 整文件一次性出结果 | `translateSegments` 等所有 batch 结束才返回；`runCommentTranslation` 结束时才构造全部 entries；hook 只 `push` 一次 | `comment/translateSegments.ts`、`comment/useCommentTranslation.ts`、`hooks/useCommentTranslateActions.ts` |
| 切 tab 译文消失 | T4 卸载非活动 `EditorView`；`EDITOR_STATE_FIELDS` 只序列化 `history`，`commentTranslationField` 未持久化；按钮 hook 状态随卸载归零 | `hooks/useEditorDocSync.ts`、`utils/editorStateCache.ts`、`components/FileViewer.tsx` |
| 重开文件不显示已有译文 | 段级 SQLite 缓存虽已持久化，但打开文件没有任何 cache 回填入口 | `hooks/commentTranslationCacheSingleton.ts`、`hooks/useCommentTranslateActions.ts` |
| 失败不好排查 | 引擎只保留 reason/kind；无 raw response、无失败段原文/上下文；UI 只有 chip 与首条通知 | `comment/translateSegments.ts`、`hooks/commentTranslationFailures.ts`、`commentView.ts` |
| 没有翻译中动画 | 只有头部按钮 `Loader2`；`entries` 无 pending 态，渲染层无 loading widget | `comment/commentTranslations.ts`、`comment/commentDecorations.ts`、`comment/commentView.ts`、`styles/components/editor.css` |
| 无选区翻译 | 管线只有整文件/`onlyGroups` 重试；选区工具条无翻译动作 | `hooks/useSelectionAiController.ts`、`components/SelectionToolbar.tsx`、`selection-ai/*` |

## 2. 总体边界与不变量

- 译文只进 CodeMirror 装饰层，**不改文档**（AC15）。
- 译文数据仍走模块级 `StateField`（`commentTranslationField`）+ `StateEffect`（`setCommentTranslations`）；**禁止**接入 `useEditorExtensions` 的 `extensions` 依赖（会 `reconfigure` 丢 lint）。
- 注释中的 `code` / `fence` 段永不进入 prompt；不新增正则注释解析器。
- 段级持久化缓存是翻译内容的**唯一事实源**；entries 是从当前源码 + 缓存/新译文**派生**的视图状态，不新增 entries 级持久化镜像。
- 不新增 Rust 命令/IPC/事件；复用 `PersistentKeyValueStore` + `createSqliteCachePort`。
- `src/features/editor/**` 不新增裸 `setTimeout` / `setInterval` 做防抖/轮询（性能契约）；动画用 CSS。
- 组件体积 ratchet：`FileEditor.tsx` 已 300 行，**不改其行数**（优先抽 hook/新文件）；`FileEditorView.tsx` 260、`EditorHeader.tsx` 265、`useCommentTranslateActions.ts` 423（不受组件红线但避免膨胀，拆 helper 文件）。

## 3. 子任务 1：渐进式翻译与加载动画

### 3.1 引擎增量产出（`comment/translateSegments.ts`）

扩展类型（向后兼容，旧字段保留）：

```ts
export interface EngineSegment {
  address: string;
  text: string;
  forbiddenTexts?: readonly string[];
  /** 所属注释组（startLine）——用于按组凑批与组级 settled 判定 */
  groupKey?: number;
}

export interface SegmentOutcome {
  address: string;
  status: 'translated' | 'failed';
  text?: string;
  reason?: string;
  failureKind?: FailureKind;
  // 失败诊断字段（子任务 3 扩展）
  rawResponse?: string;
  attempts?: number;
}

export interface TranslateSegmentsOptions {
  // ...现有字段
  /** 每批（含缓存命中首轮）产出**最终**结果时回调；严格重试结束后才判定该批失败 */
  onOutcomes?: (outcomes: readonly SegmentOutcome[]) => void;
}
```

行为：

1. **缓存命中**：`getMany` 完成后，对命中段立即 `onOutcomes`（按 alias 展开到所有 address），不等模型。
2. **按组凑批**：当 segments 带 `groupKey` 时，先按组（保持文档顺序）切分，再在组内用 `planTranslationBatches` 按 tokenBudget 凑批，最后 flatten；不同组的段不混在同一批。无 `groupKey` 时保持现有行为（文档翻译/旧测试不受影响）。
3. **批结果回调时机**：每批 first attempt 后若 rejected 非空且 `retryFailed` 且未 abort，则执行 strict retry；**两次尝试全部结束后**才对该批所有段 `onOutcomes` 最终结果（成功 / 失败）。避免「先报失败后 strict 成功」让控制器提前 settled。
4. **transport 失败**：批异常时对该批段产出 `status:'failed'`、`failureKind:'transport'`、`reason`（错误消息）。
5. **abort**：不再发起新批；已产出结果保留；未处理段不产出 outcome（控制器在结束时清掉 pending）。
6. 现有 `translations` / `failureReasons` / `failureKinds` / `cacheHits` / `aborted` 返回值保持不变，最终结果由累计状态汇总。

### 3.2 控制器增量聚合（`comment/useCommentTranslation.ts`）

新增选项：

```ts
export interface RunCommentTranslationOptions {
  // ...现有
  /** 增量推送：每次 entries 变化（pending 出现/替换/清除）回调完整 entries 数组 */
  onUpdate?: (entries: readonly CommentTranslationEntry[]) => void;
  /** 仅从缓存还原：不调用模型 turn，未命中段保持未译 */
  cacheOnly?: boolean;
  /** 选区行范围（1-based，含端点）：只处理与该范围相交的注释组 */
  rangeLines?: { startLine: number; endLine: number };
}
```

- 作用域统一：`onlyGroups`（单组重试）与 `rangeLines`（选区）都视为 **scoped run**；整文件 run 为 replace 语义。
  - 组循环入口过滤：`scope`（onlyGroups）或 `rangeLines` 不命中的组直接跳过（不分类/不送翻）。
  - 合并：`mergeCommentEntries(previousEntries, currentEntries, scoped ? [...targetGroupKeys] : undefined)`。现有 `mergeCommentEntries` 的 `onlyGroups` 参数只用于区分 replace/merge；保留其签名语义，scoped 时传入非 `undefined`（即使空数组）以保留外部 entries。
- 维护每组状态：
  ```ts
  interface GroupState {
    plan: GroupPlan;
    addresses: Set<string>;      // 该组可翻段 address
    settled: Set<string>;        // 已得到最终 outcome 的 address
    texts: Map<Segment, string>;
    reason?: string;
    failureKind?: FailureKind;
    failureDetails?: ...;        // 子任务 3
  }
  ```
- **开始阶段**：构建完 plans 后，对每个有可翻段的组产出 pending entry（`{ from, to, text: '', groupKey, pending: true }`）；`cacheOnly` 模式**不产出 pending**，只等缓存命中产出结果。
- 收到 `onOutcomes`：更新对应组的 texts/失败信息；当组内所有 address 都 settled → 用 `rebuildBlock` 生成最终 entry，替换 pending。每次变化调用 `onUpdate(merge(previous, current, scoped))`。
  - 失败组也产出 entry（`text` 可为空/部分重建 + `reason`/`failureKind`），与现有失败 chip 行为一致。
- **结束**：移除所有未 settled 的 pending；调用一次 `onUpdate(finalEntries)`；返回 `CommentTranslationResult`（现有字段 + 子任务 3 的诊断字段）。
- **`cacheOnly`**：引擎只查缓存、不跑 batch；`requestedSegments` 仍统计可翻段数，`translatedSegments` = 命中段数，`cacheHits` = 命中数；不产出 pending；不调用 `turn.run`。
- `onProgress`：继续透传引擎进度；渐进中 `done/failed` 按已 settled 段更新；结束时 hook 用 result 覆盖统计。

### 3.3 数据模型与渲染

`CommentTranslationEntry` 增加：

```ts
/** true = 正在翻译中的占位条目（text 为空，渲染加载动画；结束时清除） */
pending?: boolean;
```

- `commentDecorations.ts`：
  - `CommentDecoration` 增加 `pending?: boolean`。
  - 过滤条件改为 `if (!entry.pending && !entry.text.trim() && !entry.reason) continue;`。
  - pending 条目的 `kind/at` 与正常条目一致（below/inline 在 `to`，hover 在 `from`）；透传 `pending`。
- `commentView.ts`：
  - 新增 `PendingWidget`（below/inline 各一或统一带 variant），`eq` 比较 pending 字段；`toDOM` 渲染骨架占位节点，类名：`cm-comment-translation cm-comment-translation--below cm-comment-translation--pending`（inline 同理）；`hover` 模式在 `HoverAnchorWidget` 的 title 显示「翻译中…」，加 `--pending` 类。
  - `BelowWidget` / `InlineWidget` 的 `eq` 与构造参数继续保留，pending 用独立 widget 类避免与译文/失败逻辑耦合。
  - `buildBlockDecorationSet` / `buildPluginDecorationSet` 自动覆盖 pending（无需分支，spec 层已产出）。
  - `ignoreEvent`：pending widget 返回 `true`（不拦截点击/选中）或与译文一致；below block 无事件；inline pending 不参与交互。
- `styles/components/editor.css`：
  - `.cm-comment-translation--pending` 骨架条样式：使用 `--bg-secondary`/`--border` 等 token，禁止裸色值；
  - 动画：`@keyframes cm-comment-translation-shimmer`（背景渐变平移或 opacity pulse），`animation: ... 1.2s ease-in-out infinite`；
  - `@media (prefers-reduced-motion: reduce)` 关闭动画（保留静态占位）；
  - 注意 CM 运行时样式在 `@layer` 外，覆盖用 `!important` 的既有约定。
- `useCommentTranslateActions.ts`：
  - `run()` 支持 `rangeLines` 与 `cacheOnly`，传 `onUpdate`：每次 `push(state.mode, entries)`（注意用最新 mode ref，避免闭包旧 mode）。
  - 增加 `runRange(range)` / `restoreFromCache()`；`start()` 保持整文件语义。
  - `push` 是唯一写入口；`pending` 与最终 entries 都走它。
  - abort/卸载：`abortRef` 语义保持；停止后由控制器最终 `onUpdate` 清掉 pending。
- 测试：
  - `translateSegments.test.ts`：按组分批（跨组不混批）、缓存命中先回调、strict 重试后只回调最终结果、abort 不产出 pending/保留已完成、transport 失败 outcome。
  - `useCommentTranslation.test.ts`：pending 出现 → 组 settled 替换 → 结束时无 pending；停止保留已完成并清除 pending；`rangeLines` 只处理相交组且保留外部 entries；`cacheOnly` 零 turn 调用且只返回命中。
  - `commentDecorations.test.ts` / `commentView.test.ts`：pending 条目在 below/inline 渲染、off 不渲染、hover title；真实 EditorView 挂载后 pending DOM 出现、完成后消失。
  - `stylesWiring.test.ts`：断言 pending 类名与 keyframes 选择器存在。

## 4. 子任务 2：译文缓存与恢复

### 4.1 恢复机制（cache-only rehydration）

- 复用 `runCommentTranslation({ cacheOnly: true, ... })`：从当前 `EditorView` 的 `state.doc` + `syntaxTree` 重新提取/分组/分段，查询共享持久化段缓存（`getSharedCommentCache()`），把命中段重建为 entries；**不创建/调用 turn**（`createTauriTurn` 不调用或延迟创建）。
- 不新增 entries 持久化 store；SQLite 段缓存是唯一事实源，重启应用天然生效。
- 内容变化/已删注释：位置按当前源码重算；address 是内容哈希，未变段命中、变段 miss；不会显示错位旧译文。
- `cacheOnly` 结果不产出 pending 动画；命中 entries 立即 `push(state.mode, entries)`。

### 4.2 触发时机与视图就绪

- 问题：`CommentTranslationButton` 在 `EditorHeader` 中先于 `CodeMirror` 挂载，mount effect 时 `editorViewRef.current` 仍为 `null`；不能依赖「视图出现必然重渲」。
- 方案：在 `api/editorViews.ts`（或新 `api/editorViewLifecycle.ts`）增加视图创建订阅：
  ```ts
  export function subscribeEditorViewCreated(listener: (view: EditorView) => void): () => void;
  export function notifyEditorViewCreated(view: EditorView): void;
  ```
  - `useEditorViewSnapshot.handleCreateEditor` 在 `editorViewRef.current = view` 后调用 `notifyEditorViewCreated(view)`（`useEditorViewSnapshot.ts` 251 行，只加 1 行调用 + import）。
  - `useCommentTranslateActions` 在 mount effect 中先检查当前 `editorViewRef.current`，并订阅；仅当通知的 view === `editorViewRef.current`（或与当前引用匹配）时触发恢复。视图重建（预览切回源码 / 切 tab 回来）也会触发，覆盖「重新打开」场景。
  - 防止重复恢复：用 ref 记录「本次视图实例已恢复」/generation；StrictMode 双挂载幂等（同 view 不重复跑或结果幂等覆盖）。
- 与翻译竞争：
  - 恢复是异步的（缓存 `getMany`）。记录 `runGenerationRef`（每次 `run`/`runRange` 自增）；恢复结果回来时若 generation 已变或已卸载/视图销毁，丢弃。
  - 正在翻译时不启动恢复；用户先点 `start` 时取消/作废在途恢复。
  - `autoWarm` 开启时：可先恢复（命中立即显示），再 `start()` 翻译缺失段；`start` 本身渐进产出缓存命中组，故即使跳过独立恢复也不会重复请求命中段。实现时避免重复并发，`lastWarmedFileRef` 防重入保持。

### 4.3 头部状态恢复

- 恢复结果套用与 `run` 结束时相同的统计口径：
  - `total = result.requestedSegments`
  - `done = result.translatedSegments`
  - `failed = result.entries.filter(e => e.reason !== undefined && !e.pending).length`
  - `cacheHits = result.cacheHits`
  - `codeSegments` / `skippedGroups` 同 result
- 部分命中时 `done < total`：按钮显示已有译文（`hasResult` 为 `total>0 && done>0`），点击触发 `start()`，缓存命中组立即出现，仅缺失段请求模型。
- 恢复后设置 `lastSourceRef.current = source`，避免 content 同步误触发「内容变化清空」；现有「文档内容变化清空译文」行为保留（重新切 tab/重开时由 cache-only 恢复未变注释的译文）。

### 4.4 测试

- `useCommentTranslateActions.test.ts`：
  - 模拟视图创建（`notifyEditorViewCreated`）→ 恢复命中 → entries 进 StateField、`runMock` 零调用、state 统计正确。
  - 视图创建前不恢复；卸载后迟到恢复结果丢弃；`start` 与恢复竞争不覆盖。
  - 内容变化后重开/重建视图只恢复未变注释（旧 address miss）。
  - `cacheOnly` 不调用 `createTauriTurn` / `runMock`。
- `useCommentTranslation.test.ts`：`cacheOnly` 零 turn 调用、只返回命中 entries、统计口径。
- `editorViews` 生命周期单测（订阅/通知/退订）；`useEditorViewSnapshot` 接线断言（handleCreateEditor 通知）。

## 5. 子任务 3：失败诊断

### 5.1 引擎诊断数据

- 失败信息扩展（保留现有 `failureReasons` / `failureKinds` 兼容字段）：
  ```ts
  export interface FailureDetail {
    address: string;
    source: string;          // 失败段原文（送翻文本）
    kind: FailureKind;
    reason: string;
    /** 原始模型响应摘要（截断，如 2000 字符；transport 失败可为 undefined） */
    rawResponse?: string;
    /** 尝试次数（1 = 首次；2 = strict 重试后仍失败） */
    attempts: number;
  }
  ```
  - 新增 `TranslateSegmentsResult.failures: FailureDetail[]`（按首次失败顺序）。
  - `rawResponse` 截断工具纯函数（如 `truncateDiagnostic(raw, 2000)`，保留头尾并标注截断）；transport 错误保留 `error.message`（含 stack 可选）。
  - 校验失败：`acceptBatch` 记录 `missing segment in response` / `verifyComment` reason；strict 重试仍失败时 `attempts=2`，`rawResponse` 取最后一次尝试的 raw（可选同时保留首次原因，如 `previousReason`；设计最小实现：保留最新 reason/raw + attempts）。
  - transport 失败：`kind:'transport'`、`attempts:1`、`reason` 为错误消息；若错误对象有 stack 可附在 `rawResponse` 或独立字段。
- 控制器结果新增：
  ```ts
  export interface CommentFailureDetail extends FailureDetail {
    groupKey: number;        // 组 startLine
    fromLine: number;
    toLine: number;
  }
  ```
  并在 `CommentTranslationResult` 增加 `failures: CommentFailureDetail[]`；`failureReasons`/`failureKinds` 继续填充供现有 UI/测试使用。

### 5.2 诊断模块与日志

- 新文件 `hooks/commentTranslationDiagnostics.ts`（纯函数 + 单一日志副作用点）：
  - `buildDiagnosticReport(params): CommentTranslationDiagnosticReport`：包含 `filePath`、`targetLanguage`、`agentId`、`modelId`、`profile`、`timestamp`、`failures`（含 groupKey/行范围/原文/kind/reason/rawResponse/attempts）。
  - `formatDiagnosticReport(report): string`：可复制文本（JSON 或结构化文本）。
  - `logDiagnosticReport(report): void`：仅当 `failures.length > 0` 时 `console.error('[CommentTranslation] 翻译失败诊断', report)`（避免无失败噪声）。
- Hook 在 `run`/`runRange` 结束时生成 report，写入日志；把 report 存进 hook state（如 `diagnostics`）并保留在模块级 per-file 会话表（可选，至少当前 tab 状态可查看；tab 切换后可恢复显示上次诊断——用 `Map<fileIdentity, report>`，fileIdentity 走 `editorIdentityOfTab`/`FileRef`，不手写字符串拼接；若身份取不到则仅内存 state）。
- 现有 `commentTranslationFailures.ts`：保留 `summarizeTransportFailures` / `notifyTransportFailures`；通知文案可包含首个 reason（保持现有测试），并在 hook 里同时输出完整日志。

### 5.3 UI

- 新增 `components/CommentTranslationFailureDialog.tsx`（使用 `@/ui` 的 `Dialog` / `DialogContent` / `DialogHeader` / `DialogTitle` / `DialogDescription` / `DialogFooter`）：
  - 展示上下文：文件路径、目标语言、agentId/modelId、profile。
  - 失败列表：组行范围（startLine-endLine）、失败类型（validation/transport 中文标签）、原因、原文（`pre`/`code` 等宽、可滚动）、原始响应摘要（可折叠或 pre）。
  - 按钮：复制全部诊断（`navigator.clipboard.writeText(formatDiagnosticReport(...))`，成功后给反馈）、单条复制（可选）、关闭。
  - 无失败时不渲染/不打开。
- `CommentTranslationButton.tsx`：
  - `failed > 0` 且非 running 时，在按钮旁渲染一个可点击的失败指示（小警告图标/`失败 N`），点击打开详情对话框；保持原翻译按钮点击语义（翻译/停止/重翻）不变。
  - 入口 wiring 测试 `entryWiring.test.ts` 需保持/更新（仍检查 `actions.start()`/`actions.stop()`/`supported` 等）。
- 失败 chip（`commentView.ts`）：
  - `title` 可补充 `attempts`/kind 说明；点击 validation chip 单组重试保持；transport chip 不挂重试保持。
- 测试：
  - 引擎：validation 失败包含 rawResponse/attempts；strict 重试成功后不进入 failures；transport 失败包含错误消息；raw 截断。
  - 控制器：failures 含 groupKey/行范围/原文。
  - diagnostics：无失败不 log；有失败 log 含结构化字段；format 输出可复制且含关键信息。
  - UI：按钮失败指示打开对话框、对话框展示各字段、复制调用 clipboard、关闭；无失败不显示指示。
  - 现有 `commentTranslationFailures.test.ts` 不回退。

## 6. 子任务 4：选区翻译

### 6.1 共享控制器接线（避免两份状态）

- 复用现有 `useCommentTranslateActions` 实例（在 `CommentTranslationButton` 内），通过模块级注册表暴露给选区入口：
  - 新文件 `hooks/commentTranslationControllerRegistry.ts`（与 `commentRetryBridge` 同模式）：
    ```ts
    export interface CommentTranslationController {
      supported: boolean;
      translateRange(range: { startLine: number; endLine: number }): Promise<CommentTranslationResult | null>;
    }
    export function registerCommentTranslationController(
      target: { readonly current: EditorView | null },
      controller: CommentTranslationController,
    ): () => void;
    export function commentTranslationControllerFor(view: EditorView | null): CommentTranslationController | undefined;
    ```
  - 注册表存 `{current}` 引用（视图挂载时可能还是 null），命中时按 `target.current === view` 匹配；分屏多编辑器互不串。
  - `useCommentTranslateActions` 每次提交重注册（与 `useCommentRetryChipBridge` 同模式，闭包最新）；`runRange(range)` 内部调 `run({ rangeLines: range })` 并返回结果（`null` 表示未启动/正在运行/无视图）。
- `useSelectionAiController` 增加 `editorViewRef` 参数（`useFileEditorState` 调用处透传，`FileEditor` 只改一行调用不增行）：
  - `SelectionAiPanelBinding` 增加 `onTranslateSelection: () => Promise<DispatchSelectionAiResult>`（复用 `SelectionAiResult`）。
  - 实现：无选区 → `{ok:false,error:'当前没有选中代码'}`；无 controller 或 `!supported` → `{ok:false,error:'当前文件不支持注释翻译'}`；`controller.translateRange(selectionLines)` 返回 `null` → `{ok:false,error:'翻译正在进行中'}`；`result.requestedSegments === 0` → `{ok:false,error:'选区没有可翻译的注释'}`；成功 → 关闭面板/工具条（沿用 `finishDispatch` 的清理语义：清选区 + 关面板）并返回 `{ok:true}`。
  - 选区范围用现有 `selectionLines`（`startLine`/`endLine`，1-based）；组相交判据 `group.startLine <= endLine && group.endLine >= startLine`。
- 不支持/只读门控：`SelectionToolbar` 新增 `canTranslateSelection: boolean`（由 `FileEditorView` 计算 `canEdit && !showPreview && isTranslatableCommentFile(tab.filePath)`，一行 import/一行 prop）；为 false 时不渲染翻译入口。

### 6.2 UI 入口

- `SelectionAiTrigger`（胶囊）：在 `Ask AI` 与 `Copy` 之间增加「翻译」按钮（图标用 `Languages`，文案「翻译」/ title「翻译选区内注释」），点击直接调用 `onTranslateSelection`；失败时通过通知中心提示（或由父级传入统一错误处理）。
- `SelectionAiPanel`（展开面板）：快捷动作行增加「翻译」按钮（放在 `Explain/Review/Fix` 前或后并用分隔线区分「本地翻译」与「AI 派发」）；点击调用 `onTranslateSelection`，busy 时禁用，失败时复用面板内联 `error` 展示（与 AI 动作一致），成功后面板关闭。
- 可访问性：按钮有 `aria-label`/`title`；不破坏现有 Esc 两级语义、焦点归还与工具条定位。
- 交互细节：选区翻译运行中按钮 busy/禁用；完成后工具条关闭，编辑器内选区内组显示渐进加载→译文；选区外译文保持不变。

### 6.3 控制器范围过滤与合并

- `RunCommentTranslationOptions.rangeLines` 在组循环入口过滤（见 §3.2），并标记 scoped 合并：保留选区外 previous entries；选区内 pending/最终 entries 替换对应 groupKey。
- 单组重试 `onlyGroups` 与选区 `rangeLines` 可同时存在？调用方不会同时传；若同时传按交集处理（实现简单：两者都检查）。
- 缓存/去重/校验/重试仍由引擎统一处理；选区翻译的段同样写入持久化缓存。
- 测试：
  - 控制器：`rangeLines` 只翻译相交组；不相关组不产生 entry、不送 prompt；选区外 previous entries 保留；选区无注释 → `requestedSegments=0` 且零 prompt。
  - `useSelectionAiController` / `SelectionToolbar` / `SelectionAiPanel` / `SelectionAiTrigger`：翻译入口显示门控、点击调用、成功关闭、错误内联/通知、busy 禁用；现有 Ask/Explain/Review/Fix/复制用例不回退。
  - 端到端（真实 EditorView + hook）：选区翻译渐进 pending → 译文；选区外已有译文不消失；单组重试仍正常。
  - wiring 护栏：更新/新增静态断言确保选区入口接到 controller、FileEditorView 传入门控、不破坏 `entryWiring` 现有断言。

## 7. 测试与验证策略

- TDD：每个子任务先写 Red 测试（纯函数 node 环境；渲染/交互 jsdom + 真实 `EditorView`），确认变红再实现；修复类用例做变异验证（改回缺陷版本必须红）。
- 测试分层：
  - 纯函数：`translateSegments` / `useCommentTranslation` / `commentDecorations` / diagnostics format / registry 纯逻辑 → node。
  - 渲染：`commentView`（真实 EditorView，below block widget 在 jsdom 可渲染）、`CommentTranslationButton`、`SelectionToolbar` / `SelectionAiPanel` / `SelectionAiTrigger`、`CommentTranslationFailureDialog` → jsdom。
  - hook：`useCommentTranslateActions`（mock `createTauriTurn`、注入 MemoryCache）、`useSelectionAiController`、`useEditorDocSync` 相关。
  - 静态护栏：`entryWiring.test.ts`、`editorWiring.test.ts`、`stylesWiring.test.ts`、`singleSourceGuards.test.ts`、`check_editor_perf_contracts`、`check_component_size`。
- 收尾只跑一次 `pnpm check:quick`（不主动跑全量 `pnpm check`）；Rust 侧无改动。
- 不修改 `.trellis/spec` 之外的行为契约；实现完成后同步 `.trellis/spec/frontend/comment-translation.md`（新增渐进/恢复/诊断/选区契约与踩坑）。

## 8. 风险与回滚点

| 风险 | 缓解 |
| --- | --- |
| 渐进 dispatch 过频导致编辑器卡顿 | 按组 settled 才推送（不是每段），批量合并；每批只 `setCommentTranslations` 一次；测试断言 dispatch 次数合理 |
| pending entry 与失败/重试/合并互相污染 | pending 只在当前 run 内存在，结束/abort 时清除；`mergeCommentEntries` scoped 只按 groupKey 替换；测试覆盖停止/重试/选区 |
| 视图就绪订阅泄漏或重复恢复 | 订阅返回退订；仅匹配当前 view；generation/已恢复 ref 防迟到/重复；StrictMode 幂等测试 |
| cache-only 恢复与 `autoWarm`/手动 start 竞争 | generation 守卫 + 正在运行时不恢复；start 自身渐进命中缓存，重复请求被段缓存拦截 |
| 失败诊断包含敏感原文/响应导致体积或隐私问题 | rawResponse 截断（如 2000 字符）；仅内存/日志；UI 可复制；不写盘/不外发 |
| 选区翻译破坏选区外译文 | scoped 合并保留外部 entries；真实 EditorView 端到端测试；选区为空/无注释零请求 |
| 组件体积/性能护栏变红 | 新增逻辑优先落新文件/hook/registry；不增加 FileEditor 行数；无裸定时器；收尾 `pnpm check:quick` |
| 既有行为回归（chip 重试、通知、显示模式、U2 代码不翻） | 保留旧字段/API；现有测试全量跑；单源护栏与 wiring 测试更新后仍钉住入口 |

回滚点：四个子任务按 progressive → restore / diagnostics / selection 顺序推进；每个子任务独立可回滚（新文件/可选字段为主），父任务最终集成检查确认无跨子任务半成品。
