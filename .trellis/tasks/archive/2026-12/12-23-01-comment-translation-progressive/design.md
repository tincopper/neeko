# Design：渐进式分段翻译与翻译中动画

> 跨子任务总设计见父任务 `design.md` §3；本文件记录本子任务落点与关键实现取舍。

## 1. 类型与数据流

```
源码 + AST
  → extract/group/classify/segment
  → plans（每组：segments ↔ address）
  → [普通] 先推 pending entries → 引擎 onOutcomes（缓存命中 → 每批最终结果）
  → 组内全部 address settled → rebuildBlock → 最终 entry 替换 pending
  → onUpdate(merged entries) → hook push → setCommentTranslations → commentView 重绘
  → 引擎结束 → 去掉未 settled pending → onUpdate(final) → result 返回
```

### 引擎 `translateSegments.ts`

- `EngineSegment` 增加可选 `groupKey?: number`。
- 新增：
  ```ts
  export interface SegmentOutcome {
    address: string;
    status: 'translated' | 'failed';
    text?: string;
    reason?: string;
    failureKind?: FailureKind;
    rawResponse?: string;
    attempts?: number;
  }
  ```
  `TranslateSegmentsOptions` 增加 `onOutcomes?: (outcomes: readonly SegmentOutcome[]) => void`。
- 按组凑批：若 `scopedSegments`（作用域收窄后）中存在 `groupKey`，按 `groupKey` 分组（保持首次出现顺序），每组内调用现有 `planTranslationBatches(groupSegments, tokenBudget)` 后 flatten；不同组不混批。无 `groupKey` 时保持原逻辑，保证文档翻译/旧测试不变。
- 缓存命中：`getMany` 后立即对命中段产出 `translated` outcome（展开 alias addresses）；不等待模型。
- 批次回调：`runBatch` 后先处理 strict 重试（若 `retryFailed` 且 rejected 非空且未 abort），再对该批所有段产出**最终** outcome（`translations[address]` 有值 → translated，否则 failed 取 `failureReasons/failureKinds`）。这样 strict 成功的段不会被提前报告失败。
- transport 失败：批异常时对该批段产出 failed（`failureKind:'transport'`，`reason` 为错误消息）。
- abort：不发起新批；已产出 outcome 保留；未处理段不产出 outcome。最终返回字段保持现有形状（`translations` / `failedAddresses` / `failureReasons` / `failureKinds` / `cacheHits` / `aborted`）。
- `cacheOnly?: boolean`（与子任务 2 共用契约）：为 true 时跳过凑批与 turn 调用，只返回缓存命中；`turn` 在该模式下可为 `undefined`；非 cacheOnly 缺少 turn 属于编程错误（显式 throw）。

### 控制器 `useCommentTranslation.ts`

- `RunCommentTranslationOptions` 增加：
  - `onUpdate?: (entries: readonly CommentTranslationEntry[]) => void`
  - `cacheOnly?: boolean`
  - `rangeLines?: { startLine: number; endLine: number }`
  - `turn?: TranslateTurn`（`cacheOnly` 时允许缺省）
- 组过滤：`onlyGroups` 与 `rangeLines` 都生效（同时提供按交集）：仅保留满足条件的组；`scope` 标志 = `onlyGroups !== undefined || rangeLines !== undefined`。
- 构建 `GroupPlan` 时记录 `groupKey = group.startLine`、`from/to`（`positionOfLines`）与 address 列表；为每个 plan 建 `GroupState`：
  - `settled: Set<string>`
  - `outcomes: Map<string, SegmentOutcome>`（按 address）
  - `addressToSegments: Map<string, Segment[]>`
- 初始 pending：`cacheOnly === false` 时为每个 plan 产出 `{from,to,text:'',groupKey,pending:true}`；`cacheOnly` 不产出 pending。
- `onOutcomes` 处理：
  - 对每个 outcome 更新包含该 address 的所有 GroupState（同一 address 可被多组共享，例如重复注释）；
  - 若该组 `settled.size === plan.addresses.size`，按 `plan.addresses` 的文档顺序取译文/首个失败原因/类型，调用 `rebuildBlock` 生成最终 entry（失败组保留 reason/failureKind；全失败且无 reason 不产 entry）；
  - 用 `Map<groupKey, Entry>` 维护当前 entries（pending/最终），按 `from` 排序，`mergeCommentEntries(previousEntries ?? [], current, scope ? targetGroupKeys : undefined)` 后 `onUpdate`。
  - `targetGroupKeys`：本次作用域命中的组 startLine 集合（scoped 时传非 undefined，即使为空数组，保证外部 entries 保留）。
- 引擎结束：移除未 settled 的 pending，生成最终 entries，调用一次 `onUpdate`，返回现有 `CommentTranslationResult`（`requestedSegments` = pending.length，`translatedSegments` = settled 译文段数，失败/缓存计数沿用引擎结果）。
- `mergeCommentEntries` 现有签名保留（其 `onlyGroups` 仅区分 replace/merge，不按值过滤）；新增测试钉住 scoped 空集合保留外部 entries 的语义。
- 中止语义：abort 后引擎返回已完成结果；控制器最终 entries 不含 pending；已完成组保留。

### 数据模型与渲染

- `commentTranslations.ts`：`CommentTranslationEntry` 增加 `pending?: boolean`；更新注释说明 pending 是 run 内瞬态。
- `commentDecorations.ts`：`CommentDecoration` 增加 `pending?: boolean`；过滤条件改为 `!entry.pending && !entry.text.trim() && !entry.reason` 才跳过；透传 pending。
- `commentView.ts`：
  - 新增 `PendingWidget`（below / inline 两个变体或一个带 variant 字段），`eq` 比较 `pending` 相关字段；`toDOM` 生成骨架节点：below `div.cm-comment-translation.cm-comment-translation--below.cm-comment-translation--pending` 内含若干 `.cm-comment-translation__skeleton-line`；inline `span.cm-comment-translation.cm-comment-translation--inline.cm-comment-translation--pending`；`ignoreEvent()` 返回 `true`（不参与交互/选中）。
  - `HoverAnchorWidget` 增加 `pending` 字段；`toDOM` 在 pending 时加 `cm-comment-translation__hover-anchor--pending` 与 `title = '翻译中…'`。
  - `toDecoration` 根据 spec.pending 选择 PendingWidget / 正常 widget；`buildBlockDecorationSet` / `buildPluginDecorationSet` 不变（由 spec 驱动）。
  - 保留现有 `createBelowWidgetForTest` 兼容；可按需增加 pending 测试钩子。
- `styles/components/editor.css`：
  - `.cm-comment-translation--pending`：骨架条（`background: color-mix(...)` 使用现有 token，圆角/间距与正常块一致）；
  - `.cm-comment-translation__skeleton-line`：固定高度/宽度（如 70% / 45%），背景渐变；
  - `@keyframes cm-comment-translation-shimmer` + `animation: cm-comment-translation-shimmer 1.2s ease-in-out infinite`；`prefers-reduced-motion: reduce` 下 `animation: none`；
  - 遵循既有 `!important`（CM 运行时样式在 layer 外）与 token 规范，不写裸色值。

### Hook `useCommentTranslateActions.ts`

- 内部统一 `execute(options: { onlyGroups?; rangeLines?; cacheOnly? })`；公开：
  - `start()` → 整文件普通翻译；
  - `retryGroup(groupKey)` → `onlyGroups:[groupKey]`；
  - `runRange(range)` → `rangeLines: range`（供子任务 4 注册表调用）；
  - `restoreFromCache()` → `cacheOnly: true`（供子任务 2 调用）。
- `run` 使用 `modeRef`（随 `state.mode` 同步）作为 `push` 的 mode，避免翻译过程中用户切显示模式后被旧闭包覆盖。
- 传 `onUpdate(entries)` → `push(modeRef.current, entries)`；结束时 `push(modeRef.current, result.entries)`。
- `run` 返回 `Promise<CommentTranslationResult | null>`（`null` = 未启动：不支持/无视图/正在运行/被忽略）；现有调用方 `await actions.start()` 不受影响。
- 运行守卫使用 `runningRef`（同步置位，避免连续点击/选区调用因 state 尚未更新而并发）；`stop()` 保持 abort 语义。
- 异常 catch：记录 console.error，清除 pending（若 view 可用则 push 过滤掉 pending 的当前 entries），`running=false`。
- 不改 `CommentTranslationButton` 的既有入口门控/自动预热行为；本子任务只在 hook 内新增能力。

## 2. 测试计划

- `translateSegments.test.ts`：
  - 两个组、tokenBudget 足够大时仍分两批（`turn.calls.length === 2` 且每批只含同组文本）；
  - 缓存命中先 `onOutcomes`（不调用 turn）；
  - strict 重试：首轮失败次轮成功，`onOutcomes` 只收到一次 translated；两次都失败收到 failed 且 attempts/原因正确（attempts 字段可在本任务预留）；
  - abort 中途停止：不产出未处理批 outcome，已完成 outcome 保留；
  - transport 失败产出 failed outcome。
- `useCommentTranslation.test.ts`：
  - `onUpdate` 首次包含 pending，组 settled 后替换为译文，结束时无 pending；
  - abort 后最终 entries 无 pending、已完成组保留；
  - `rangeLines` 只处理相交组，选区外 previousEntries 保留，零相交组不产生 prompt；
  - `cacheOnly` 不调用 turn、只返回缓存命中 entries 与统计。
- `commentDecorations.test.ts`：pending 条目在 below/inline/hover 产出 spec，off 不产出；无文本无 reason 的非 pending 仍跳过。
- `commentView.test.ts`：真实 EditorView 中 pending widget DOM 类名/骨架节点出现；完成后消失；hover title；`ignoreEvent` 不拦事件。
- `useCommentTranslateActions.test.ts`：渐进 push 多次；`modeRef` 切换后不被旧 mode 覆盖；`runRange`/`cacheOnly` 契约；停止清理 pending；既有测试保持通过。
- `stylesWiring.test.ts`：新增 pending 类名/关键帧选择器断言（用 `\.name(?![\w-])` 形式避免变体误命中）。

## 3. 风险与取舍

- **按组凑批 vs token 批**：按组会略微增加请求数（每组至少一批），但换来「一段一段」的可见进度与组级 settled 语义；组内仍按 tokenBudget 合并，避免大组爆预算。测试需覆盖组内多段仍可同批。
- **pending 与失败重试**：strict 重试结束才发 outcome，防止提前 settled；控制器按最终 outcome 聚合，失败组也只在 settled 后出 chip。
- **dispatch 频次**：只在组 settled 或初始 pending 时推送，不按段/按键推送；一次翻译的 dispatch 次数 ≈ 组数 + 1，可接受且需测试约束。
- **pending 不进 previousEntries**：每次 run 结束/中止都会清除 pending；`mergeCommentEntries` 输入只来自已完成 entries，避免跨 run 残留。
