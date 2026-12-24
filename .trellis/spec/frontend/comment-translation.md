# 注释翻译（代码编辑器内）

> 把源码注释与文档性注释（docstring / JSDoc）译为目标语言，**不写源文件**。
> 实现落点：`src/features/editor/comment/`。设计全文见任务 `10-19-code-comment-translation`。

---

## 1. 三层抽象（缺一不可）

```
语法树节点  →  逻辑块（行邻接分组）  →  段（prose/code/fence/blank/tag）
```

| 层              | 为什么必须有                                                                                                                              |
| --------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| **节点**（AST） | 唯一能区分「真注释」与「字符串里的 `//`」；也提供 docstring / license 需要的位置语义                                                      |
| **逻辑块**      | 连续 `//` 在语法树里是**每行一个独立节点**（实测 Rust `/// A\n///\n/// # Example` = 7 个 `LineComment`）。逐节点翻译会打散段落、请求数 ×N |
| **段**          | 一条注释块内可能混排散文与代码。代码段必须原样保留、不进请求                                                                              |

**禁止**退回正则方案：`const url = "http://x"` 里的 `//` 不是注释，且正则给不出「是否 body 首语句」这类位置语义。

---

## 2. 注释节点名方言表（实测，不得凭猜）

| 语言                                              | 注释节点名                     | 备注                       |
| ------------------------------------------------- | ------------------------------ | -------------------------- |
| TS/JS / Rust / Go / Java（Lezer）                 | `LineComment` / `BlockComment` | `/** */` 是 `BlockComment` |
| Python / CSS（Lezer）                             | `Comment`                      | **不是** `LineComment`     |
| YAML / Shell（`legacy-modes` → `StreamLanguage`） | `comment`（**小写**）          | 树结构不同                 |

数据表在 `commentSyntax.ts`（唯一事实源）。新增语言 = 加一行，**不要**在提取逻辑里写 `if (lang === ...)`。

**shebang 例外（实测）**：`#!` **不总是注释节点** —— Python 是 `Comment`（需要门禁跳过），Shell 是 `meta`（天然不进候选集），TS 走错误恢复无节点。所以 `isShebang` 必须存在，但**测试必须用 Python 构造**；用 shell 写的用例测到的是「无注释」而非「跳过 shebang」。

---

## 3. U2 铁律：注释里的代码一律不翻

**用户决策**：死代码、示例代码、行内代码跨度、代码围栏 —— 全部不翻译。

因此：

1. `segmentBlock` 把 `code` / `fence` 段标 `translatable: false`；
2. 引擎组装 prompt 时**这些段的原文根本不出现**；
3. `verifyComment.rejectsCodeEcho` 兜底：若模型幻觉复述代码段原文 → 判失败。

**误判方向不对称**（`design.md` D2）：

| 类别                                | 判定宽度                  | 判错的后果                                               |
| ----------------------------------- | ------------------------- | -------------------------------------------------------- |
| `directive` / `license` / `shebang` | **判宽**（宁可多跳）      | 跳过多了用户能看到原文 ✅；漏过被翻 → 工具链静默失效 ❌  |
| `code`                              | **判宽**（宁可多判 code） | 多判 → 用户看到原文 ✅；漏判 → 代码被翻坏、照抄即报错 ❌ |

判定「偏宽」不等于乱判：判 `code` 必须有明确信号（代码起始词 / 代码符号组合 / 示例引导行后的缩进块）。单靠「含某个符号」会误杀 `See \`cacheKey\` for details.`。

---

## 4. 内容寻址（身份 = 文本哈希，不是行号）

- 地址 = 归一化文本的哈希（`commentAddress.ts`，唯一构造点）。
- 归一化**只折叠空白**：大小写、行内 markdown 标记、占位符都承载语义。
- 身份落在 **segment** 而非 group：组边界变化（插一行重新分组）不应让无关段失效。
- 缓存键 = `profileVersion | targetLanguage | address`。**改 prompt 或加强校验必须 +1 profile 版本**，否则旧缓存永久遮蔽新规则（无任何报错，新逻辑就是不生效）。

---

## 5. 呈现：StateField + StateEffect，不进 extensions 依赖

依据 `quality-guidelines.md` 禁止模式 10：`@uiw/react-codemirror` 在 `extensions` 身份变化时 dispatch `reconfigure`，会丢弃 lint 等经 `appendConfig` 惰性安装的扩展。

译文是**高频活数据**，若接进依赖 → 每批译文到达都重建扩展世界 → 波浪线静默消失。

正确形态（与 `lspDiagnosticsProjection.ts` 同构）：

- 模块级 `StateField`（值跨 reconfigure 保留；写成函数内 `define` 会静默归零）
- `StateEffect` 是唯一推送入口
- `commentTranslationView()` **自包含 field**（`[dataField, blockDecorationField, plugin]`）—— 让调用方不可能忘挂其中一半

### 渐进翻译与加载态（2026-12-23 新增）

- **按组凑批**：`translateSegments` 收到带 `groupKey` 的段时，先在组内按 tokenBudget 合批，
  **不同组不混批**（批是结果可见的最小单位，混批会让先完成的组等同批慢组）。无 `groupKey`
  （文档翻译/旧调用方）保持原整段凑批行为。
- **outcome 只在最终结果产出**：缓存命中在 `getMany` 后立即回调；模型批必须等 strict 重试结束
  才回调最终 `SegmentOutcome`。先报失败再报成功会让控制器把组提前 settled，失败 chip 闪一下消失。
- **控制器 `onUpdate` + `pending`**：普通翻译开始时为作用域内每组推送
  `{ text: '', groupKey, pending: true }`；组内所有 address settled 才 `rebuildBlock` 成最终 entry
  并替换 pending。结束/abort/异常时清除所有未 settled 的 pending（不残留永久动画）。
  `cacheOnly` 恢复路径不推送 pending；`onlyGroups`（单组重试）与 `rangeLines`（选区）都是
  scoped run：作用域外 `previousEntries` 保留（`mergeCommentEntries(previous, current, keepPrevious=true)`）。
  共享失败类型 / 行范围 / 默认值收敛在 `comment/commentTypes.ts`，状态迁移纯函数在
  `hooks/commentTranslationState.ts`。
- **pending 渲染**：`CommentTranslationEntry.pending` → `CommentDecoration.pending` →
  `commentView.ts` 的 `PendingWidget`（below/inline 骨架条，类名
  `cm-comment-translation--pending` + `__skeleton-line`）与 `HoverAnchorWidget` pending 标题
  「翻译中…」。`off` 模式不渲染。CSS 动画只改 `background-position`（`@keyframes
cm-comment-translation-shimmer`），`prefers-reduced-motion` 关闭动画。
- **hook 拆分（300 行 ratchet）**：`useCommentTranslateActions` 只做动作门面/重试桥接；
  状态机与执行编排在 `useCommentTranslationRunner`（≤300 行）与
  `commentTranslationExecute`。`execute` 是唯一入口（start / retryGroup / runRange /
  restoreFromCache），`runningRef` 同步守卫防并发，`modeRef` 防渐进回调覆盖运行中切换的模式，
  `generationRef` 让过期（恢复等后台）结果/回调被丢弃；`cacheOnly` 不创建/调用 turn。

### 译文缓存恢复（2026-12-23 新增）

- **视图就绪通知**：`editorViews.ts` 导出 `subscribeEditorViewCreated` / `notifyEditorViewCreated`
  （轻量生命周期事件，不是资源态镜像，红线 17）。通知只在 `useEditorViewSnapshot.handleCreateEditor`
  末尾发出；**不得**挂到 `registerEditorView`（Rename 重绑也会调用 → 误触发恢复）。
- **每个视图只触发一次**：`useCommentCacheRestore` 持 `restoredViewRef`（同 view 跳过，重复通知 /
  StrictMode 重挂载幂等）；触发条件 `enabled && editorViewRef.current === view &&
!isViewDestroyed(view) && !isBusy()`。覆盖「挂载时视图已就绪」与「按钮先挂载、视图后创建」。
- **恢复 = cache-only**：走 `execute({ cacheOnly: true })` 重新提取/分组/分段并查
  `getSharedCommentCache()`；**零模型调用**（不创建/调用 turn），不设置 `state.running`，
  不持久化 entries（段级 SQLite 缓存是唯一事实源）。恢复不经过 `onUpdate` 渐进推送，
  只在最终校验通过后整体推送一次 entries；空命中（`entries.length === 0`）不 dispatch，
  保留既有 entries。
- **过期丢弃（`isCurrent` 守卫）**：generation（与 start / retry / range 共用，代次失效丢弃）、
  `editorViewRef.current === view`、`!isViewDestroyed(view)`；cacheOnly 另加
  `view.state.doc === doc`（恢复在途文档被改 → 丢弃）。迟到结果不得覆盖新翻译，
  卸载 / 销毁后的结果不得 dispatch。
- **统计与内容变化**：恢复后 `total = requestedSegments`、`done = translatedSegments`、
  `failed`（entries 带 reason 数）、`cacheHits`、`codeSegments`、`skippedGroups` 与
  `applyTranslateResult` 同口径。内容变化清空译文的语义与 `autoWarm` 行为不变；
  部分命中时点击翻译仍只请求缺失段（缓存命中组立即显示）。

### 选区注释翻译（2026-12-23 新增）

- **单一状态机共享**：选区工具条与头部按钮必须共享同一个 `useCommentTranslateActions` 实例。
  新文件 `hooks/commentTranslationControllerRegistry.ts`（与 `commentRetryBridge` 同模式）按
  `EditorView` 匹配注册 `{supported, isRunning, translateRange}`；注册表存 `{current}` **引用**
  （视图由子组件 ref 回调创建，挂载时可能为 `null`，晚绑定仍可命中）；分屏多编辑器按 view 隔离，
  最后一次注册生效。`useCommentTranslateActions` 的注册 effect 不带依赖数组（每次提交重注册最新闭包，
  cleanup 自动注销）。
- **选区控制器**（`useSelectionAiController` + `FileEditorView`/`FileEditor` 接线）：
  `SelectionAiPanelBinding.onTranslateSelection` 走注册表；同步错误依次判
  无选区 / 无视图 / 未注册或不支持 / 正在运行（文案分别为「当前没有选中代码」「编辑器尚未就绪」
  「当前文件不支持注释翻译」「翻译正在进行中」）。通过后立即 `translateRange(selectionLines)`、
  `finishDispatch()`（清选区/关面板/关工具条）并归还编辑器焦点，返回 `{ok:true}`；延迟结果用
  `notify` 反馈：`null` →「翻译正在进行中」，`requestedSegments === 0` →「选区没有可翻译的注释」，
  reject →「注释翻译失败」。
- **门控**：`canTranslateSelection = canEdit && !showPreview && isTranslatableCommentFile(tab.filePath)`
  （`FileEditorView` 计算并下传）；`SelectionToolbar` 透传到胶囊与面板；`canTranslateSelection=false`
  时两处都**不渲染**翻译按钮。胶囊失败经 `notify(error, 'error')`，面板失败复用内联错误条；
  按钮共用 `SelectionTranslateButton`，其 hover 提示与 `aria-label` 由该模块导出的
  `SELECTION_TRANSLATE_LABEL` 单点声明（实现与 3 个测试文件共用一份，改文案不会漏改断言），
  busy 时禁用防重复点击。
  不改 `SelectionAiQuickAction` / `EditorAction` 联合（翻译不是 AI 派发）。
- **范围与合并**：复用引擎 `rangeLines`（只有与 `selectionLines` 相交的注释组进入 prompt，
  无相交组零模型请求）与 scoped `mergeCommentEntries`（选区外旧 entries 保留、选区内按组替换）；
  段级缓存照常写入，pending 动画仅出现在选区内组。

### 失败诊断详情（2026-12-23 新增）

- **类型与截断**：`comment/failureDetails.ts` 定义 `FailureKind` / `FailureDetail` /
  `CommentFailureDetail` 与 `truncateDiagnosticText`（默认上限 `MAX_RAW_RESPONSE_CHARS=2000`，
  超长保留头部 + `…[truncated N chars]`）。`FailureKind` 由该文件单点声明，`commentTypes.ts` /
  `translateSegments.ts` re-export 保持旧 import 路径。
- **引擎**：`TranslateSegmentsResult.failures: FailureDetail[]`；validation 失败记录
  `source / kind / reason / rawResponse(截断) / attempts`（strict 重试后仍失败 `attempts=2`，
  `rawResponse`/`reason` 取第二次）；strict 重试成功必须清除失败记录；strict 重试抛错保留首轮
  validation 类型、原因与 raw，只置 `attempts=2` 并附 `errorStack`；transport 抛错
  `kind='transport'` + 错误消息/stack、`attempts=1`。`cacheOnly` 无 failures。
  `SegmentOutcome` 失败分支携带 `rawResponse? / errorStack? / attempts`。
  **单一事实源**：引擎内部只维护一张 `failuresByAddress: Map<string, FailureDetail>`；
  `failedAddresses / failureReasons / failureKinds` 与 `emitOutcomes` 都在返回前由它派生
  （曾经是三份独立可变 Map，strict 重试成功时必须「四处同删」，漏一处就残留旧分类）。
- **控制器**：`CommentTranslationResult.failures: CommentFailureDetail[]` 由引擎 failures 按
  `GroupPlan.addresses` 映射到 `groupKey = group.startLine`、`fromLine/toLine`；同一 address
  被多组共享时每组各产一条，未命中组丢弃。旧字段 `failedAddresses / failureReasons /
failureKinds` 与 entry `reason/failureKind` 保持不变，类型永不由 reason 文本反推。
- **诊断文本与日志**：`hooks/commentTranslationDiagnostics.ts` 负责 `buildDiagnosticReport`
  （filePath / targetLanguage / agentId / modelId(nullable) / profile / timestamp / failures）、
  `formatDiagnosticReport`（JSON pretty，可复制）与 `logDiagnosticReport`
  （`failures.length === 0` 时直接 return；有失败才 `console.error('[CommentTranslation]
翻译失败诊断', report)`）。上报分工不变：`commentTranslationFailures.ts` 只管 transport 通知。
- **hook 状态**：`CommentTranslateState` 只增 `failureReport: CommentTranslationDiagnosticReport | null`
  （失败列表只在 `failureReport.failures` 存一份，不再另有 `state.failures`）；`createInitial` /
  `resetTranslateCounts` 归零，新一次非 cacheOnly 翻译开始时清空旧诊断，结束后构建 report、
  调用日志并写入（`useCommentTranslationRunner` 里 report 只构造一次，cacheOnly 走同一 setState
  路径）；`cacheOnly` 恢复不触碰既有 failureReport。异常 catch 不伪造 report。
- **UI**：`CommentTranslationButton` 只负责翻译/停止；失败入口由同目录
  `CommentTranslationFailureEntry` 承担（仅在 `failed > 0 && !running` 时渲染
  `aria-label="查看翻译失败详情"` 按钮 + `CommentTranslationFailureDialog`，对话框打开状态
  归该组件）。两个入口共用的图标按钮外观在 `commentTranslationIconButton.ts` 单点声明。
  `CommentTranslationFailureDialog` 只接收 `report`（不再单独收 `failures`），内部把
  失败类型文案/徽标配色做成 `Record<FailureKind, …>` 配置表，逐条失败渲染为
  `FailureDetailCard` 纯展示组件（上下文 + L 范围/类型/attempts/原因/原文/原始响应/
  错误栈；复制全部/单条诊断走 `useCopyToClipboard`，成功显示「已复制」、失败显示「复制失败」）。

### 块级译文挂点与高度模型（2026-12-24 新增）

- **块挂点契约（R1）**：`below` 块装饰的 range 位置必须是
  `blockWidgetAnchorAt(doc, entry.to)`（先把 `entry.to` 钳制到 `[0, doc.length]`，
  再取 `doc.lineAt(clamped).to` —— 吸附到文档真实行尾，编辑映射后落在行中间也不劈行），
  且 `Decoration.widget({ block: true, side: 1 })`（`WidgetAfter`）。
  **禁止**直接用 `entry.to` / 默认 `side: 0`：`side: 0` 会把 widget 插在行尾 `\n` 之前，
  CM 额外生成只含 `\n` 的空 `.cm-line`，并让 `coordsAtPos(line.to, ±1)` 返回 `null`
  （光标消失、`scrollIntoView` 失效、点击落点错位）。
- **DOM 两层结构（R2）**：`BelowWidget` 与 `PendingWidget('below')` 都是
  外层 `cm-comment-translation--below [--pending]`（只承载间距，`margin: 0`，
  `padding: 2px 0 4px`）+ 内层 `cm-comment-translation__body`（背景/左边框/圆角/
  内容 padding/`font-size: 0.92em`）。外层**严禁非零垂直 margin**：CM `HeightMap`
  用外层 `getBoundingClientRect` 测量，margin 不计入 box 会导致高度模型失真。
- **高度模型与测量（R3）**：`BelowWidget.estimatedHeight = 行数 * 18 + 12`、
  `lineBreaks = 行数 - 1`（reason 分支按 1 行）；`PendingWidget('below')` 同样声明
  `estimatedHeight`（默认 2 行）且 `lineBreaks = 0`；`InlineWidget` 为单行
  `estimatedHeight = 0 / lineBreaks = 0`。`commentDecorationsPlugin.update` 在
  payload 引用变化（或 `docChanged`）时统一调 `view.requestMeasure()`（覆盖所有
  `setCommentTranslations` 推送入口，禁止在各 dispatch 调用处手写；不用 `setTimeout`）。
- **inline 单行化（R4）**：`flattenInlineText` 把连续换行/空白折叠成单个空格并 trim，
  展示 `→ 单行预览`；完整原文放 `title`（悬停可见），失败 reason 分支的 `⚠`/title/
  重试标记语义不变。`HoverAnchorWidget` 不变。
- **文件分工（R6）**：`commentWidgets.ts` 承载 widget 类、DOM 结构与高度模型
  （`toDecoration` 含块 `side: 1`，`createBelowWidgetForTest` 测试钩子同处）；
  `commentView.ts` 只管 StateField / ViewPlugin 装配与装饰集构造（`decorationSetOf`
  统一「空集 → `Decoration.none` + `toDecoration(...).range(pos)`」）。测试直接从
  `commentWidgets` 导入 widget 与测试钩子 —— **不经 `commentView` 再导出**
  （同一文件的导出不得劈成两条导入路径）。

### 装饰来源按种类分开（硬约束）

| 装饰种类                                            | 提供者                          | 理由                                                |
| --------------------------------------------------- | ------------------------------- | --------------------------------------------------- |
| `block-widget`（`below`）                           | **`StateField`**                | CM 硬性禁止插件提供 block 装饰（见 §6 表最后一行）  |
| `inline-widget` / `hover-anchor`（含 pending 骨架） | `ViewPlugin`                    | 需要 `visibleRanges` 裁剪；`StateField` 拿不到 view |
| `pending`（below 块级骨架）                         | `StateField`（与 below 同路径） | block 装饰禁止由插件提供                            |

### 必须按 `visibleRanges` 裁剪

5000 行文件里 400 条注释，全量建 DOM widget 会卡；widget 产物常驻吃内存。用区间**相交**判定（不是完全包含），否则滚动时半条注释会闪烁。

---

## 6. 踩过的坑（按发现顺序）

| 现象                                          | 根因                                                                                                                                                             | 判据 / 修法                                                                                                                                                                           |
| --------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 所有 docstring 提取不到                       | Lezer 节点 `type.isNamed` **恒为 `undefined`**                                                                                                                   | 用「节点名是否标识符」判定具名节点                                                                                                                                                    |
| 所有 docstring 被误拒                         | `firstNamed === wrapper` 恒 false —— Lezer 游标对象**每次访问都是新实例**                                                                                        | 用 `from`/`to` **位置**比较                                                                                                                                                           |
| docstring 缩进剥离静默失效                    | 缩进基准取 `bodyLines[0]`，多行 docstring 该项恒为空串 → `startsWith('')` 恒真                                                                                   | 基准取「首个**独立成行**的非空行」                                                                                                                                                    |
| `@returns the id` 报 `doc tag name lost: the` | 把 `@returns` 后面的说明文本当成参数名                                                                                                                           | 只有 `@param` / `:param` 有参数名                                                                                                                                                     |
| `Replace:` / `Note: x` 被判 tag 且不翻译      | 字段行判据只认 `^\w+:\s`，散文也满足                                                                                                                             | 字段行必须**有缩进**（结构块内才有）                                                                                                                                                  |
| `Args:` 标题污染字段行                        | 标题（不可翻）与字段（可翻）被合并成一个 tag 段                                                                                                                  | 标题行先 flush 成独立段                                                                                                                                                               |
| 示例块只识别第一行                            | `afterExampleLead` 在首条 code 行后就被重置                                                                                                                      | 标志持续到缩进结束                                                                                                                                                                    |
| `//go:build` 被送去翻译                       | TS/Go/Java 的 `lineMarkers` 只有 `//`，`///` 剥出 `/ @ts-expect-error`                                                                                           | 标记表加 `///`（长度降序）                                                                                                                                                            |
| `// doc\n\n\nfunc A()` 被判 doc               | 空行计算差一：`to` 取了「下一行起始」，把换行算进组之后                                                                                                          | `to` = 下一行起始 − 1；空行数 = 换行数 − 1                                                                                                                                            |
| 跨文件同文重复请求                            | 去重按 address，而不同文件的 address 不同                                                                                                                        | 按**归一化文本**去重，结果按 alias 展开回所有地址                                                                                                                                     |
| below 模式 widget 完全不渲染                  | （历史误判）曾以为 block widget 不能带 `side` 而去掉 side                                                                                                        | 实测 CM 6.43.11 支持 block widget 的 `side`；below 必须 `side: 1`（WidgetAfter）且挂点吸附行尾，见本表最后一行                                                                        |
| **below 模式 dispatch 直接抛错**              | `Decoration.widget({ block: true })` 由 `ViewPlugin.decorations` 提供 —— CM 6.43.11 硬性禁止（`RangeError: Block decorations may not be specified via plugins`） | block 装饰由 `StateField` + `EditorView.decorations.from(f)` 提供；`ViewPlugin` 只留 inline / hover（唯一理由是它需要 `visibleRanges` 裁剪，而 field 拿不到 view）                    |
| **注释里的代码行凭空消失**                    | entry 是**段级**的（`entries.push({ text: translated })`），`code` 段没有 entry → 渲染时整行不见，还丢 `//` 前缀与原缩进（违反 U2 / R6.4）                       | entry 必须是**组级**：按组聚合，经 `rebuildBlock` 重建完整行（逐行带 `// ` / `*` / docstring 引号与缩进）；`requestedSegments` 是段级计数，`entries.length` 是组级计数，两者不可互换  |
| **块注释重建出重复的 `/**`/`\*/`\*\*          | 组把开闭标记行也当 `blank` 段收进来，而 `rebuildBlock` 对 `shape === 'block'` 自己补出标记                                                                       | 喂给 `rebuildBlock` 前去掉首/尾的标记段（判据：`blank` 段的所有行 `trim()` 后等于 `blockOpen` / `blockClose`）                                                                        |
| **译文块与原文视觉上无法区分**                | `commentView.ts` 产出六个类名，但 `src/styles/` 里**一条规则都没有**；300+ 测试全绿                                                                              | `editor.css` 补 `cm-comment-translation*` 六条规则；`stylesWiring.test.ts` 静态断言「类名作为选择器 token 存在」（`includes` 会被 `__reason-xxx` 变体命中，必须用 `\.name(?![\w-])`） |
| **`commentAutoWarm` 开关不生效**              | 字段在 `settings.ts` 定义、`appConfigNormalize.ts` 归一化，但全仓**零读取方**                                                                                    | `CommentTranslationBar` 里唯一读取点 + `useRef` 防重入（记录**文件路径**，切文件自然重置）；`start` 身份随状态变化，无 ref guard 时每次重渲都重发请求                                 |
| **注释译文块劈行 / 幽灵空行 / 光标消失与跳动** | below 块挂在 `entry.to`（`\n` 前）且默认 `side: 0`（WidgetBefore）→ CM 在 widget 后补空 `.cm-line`，`coordsAtPos(entry.to, ±1) === null`；外层 `margin: 2px 0 4px` 使 HeightMap 测量失真；widget 无 `estimatedHeight` 且推送后未 `requestMeasure` → scroll-anchor 视口跳动 | 挂点走 `blockWidgetAnchorAt(doc, entry.to)`（钳制 `[0, doc.length]` + `doc.lineAt(...).to`）并传 `side: 1`；块根 `margin: 0`、间距/视觉移到 `__body`（外层 padding + 内层视觉容器）；`BelowWidget`/`PendingWidget('below')` 声明 `estimatedHeight`/`lineBreaks`；`commentDecorationsPlugin.update` 统一 `view.requestMeasure()`；inline 展示文本单行化（完整原文入 `title`） |

---

## 6b. 入口接线（方案 A：编辑器内工具条）

```
FileViewer → FileEditor → CommentTranslationBar → useCommentTranslateActions → 引擎
```

**为什么多一层 `CommentTranslationBar`**：`FileEditor` 贴着 `check_component_size` 的 300 行
ratchet 红线。把「装配 hook + 条件显示 + 渲染工具条」收成独立组件后，`FileEditor` 只多一行
条件渲染 —— 否则新债直接让护栏变红（本轮实证：一体化写法让 FileEditor 涨到 331 行）。

**默认项来源**：`CommentTranslationBar` **自读** `AppConfig.translation`，不经 `FileEditor`
透传。少一层 props 传递，也避免为透传在红线文件里再加行。

**入口显示判据**：`canEdit && isTranslatableCommentFile(filePath)`。必须判 ——
`extractComments` 对 unknown 家族**静默返回空**，不判就会出现「点了按钮什么都不发生」，
比不显示按钮更糟。

**内容变化清理**：hook 记录上次翻译时的 `source`，`content` prop 变化即清空译文。
不清会留下位置已漂移的错位译文。位置本身由 `StateField.mapPos` 映射，但内容语义变了，
旧译文不再可信。

**L1 预热（R7 默认关）**：`CommentTranslationBar` 是 `AppConfig.translation.commentAutoWarm`
的**唯一读取点**。effect 必须用 `useRef` 防重入（记的是**文件路径**，不是布尔值）：
`start` 的身份随内部 state 变化，无 guard 时每次重渲都会重发一次请求。

---

## 6c. 失败组的单组重试（R6.6）

失败 chip 的点击 → **只重算该组**。四层各自的一个坑，都不产生编译/类型/渲染信号：

```
chip DOM（data-comment-retry-group）
  → 插件 eventHandlers（click）
  → 模块级注册表（{current: view} → 回调）
  → hook retryGroup(startLine)
  → 控制器 onlyGroups + previousEntries
  → 引擎 onlyAddresses
  → mergeCommentEntries 合并后 push
```

### 组标识用 `startLine`（1-based），不用下标、不用偏移

下标依赖「本次有哪些组被门禁跳过」。同一文件里门禁结果一变（把 `// eslint-disable`
改成普通注释），下标就指向**另一个组** —— 点 A 组的 chip 重试了 B 组，全程无报错。
偏移随任何编辑平移。`startLine` 由语法树位置推导，同一份源码重推后落回同一组。

### entries 必须**显式合并**，且合并职责在纯函数层

`setCommentTranslations` 是**整体替换**语义。重试一组却 push「本次算出的组」= 把其余
组的译文静默清空。所以控制器接收 `previousEntries`，由 `mergeCommentEntries` 合并：

- `onlyGroups` 缺省 → 原样返回本次结果（整文件翻译要能清掉已删除组的幽灵译文）；
- 提供时 → 保留「本次**没有重新产出**」的旧 entry，再加本次的（按 `from` 重排）。

判据是「本次有没有产出同组 entry」而不是「组号不在重试集合里」：重试可能因中止/异常
什么都没产出，那时删掉旧 entry 会让界面**比重试前更差**。

### 引擎用「入口收窄作用域」而不是四处判断

`onlyAddresses` 在 `translateSegments` 最前面 filter 一次，后续去重/缓存/凑批/校验全都
只看这批段。四处各加一次判断的话，漏任何一处都表现为「别的组被重译」（只是变慢）
或「被过滤的段又出现在结果里」（错误）。

### chip 可达性有两道静默杀手

| 杀手                                   | 后果                                                                                                   | 约束                                                                          |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------- |
| `WidgetType.ignoreEvent()` 返回 `true` | CM 的 `eventBelongsToEditor` 直接丢弃事件，`eventHandlers` 收不到                                      | 行内 widget 必须返回 `false`；**行内模式的 chip 就是整个 widget**，用例要点它 |
| 注册要求「已有 view 才注册」           | 视图由子组件 ref 回调创建，挂载时 `current` 还是 `null`；祖先被 `React.memo` 挡住时不会重渲 → 永不注册 | 注册表存**引用**（`{current}`），命中时才读                                   |

回调经模块级注册表而不是 `extensions` 依赖：后者身份抖动会触发 `reconfigure`，丢掉
lint 等经 `appendConfig` 惰性安装的扩展（AC16 / 禁止模式 10）。注册表按 view 索引而不是
全局单槽：分屏时组号在不同文件里可能都叫 3。

### 工具条与 chip 是两种粒度

工具条按钮 = 重试**全部**失败组（整文件重跑，缓存保证不重复请求）；
chip = 重试**这一组**。两者走不同到达路径（React 节点 vs widget DOM），不可互相替代。

---

## 7. 单一实现清单（禁止再写第二份）

重复的危害不在「体积」，而在**漂移无人知**：副本与原件行为一致时测试全绿，
只有原件改了副本没跟上才出事 —— 而那时早已没人记得有副本。下列几处只能有**一个实现**，
已由 `comment/__tests__/singleSourceGuards.test.ts` 静态钉住。

| 能力                   | 唯一实现                                                                                             | 消费者                                                        |
| ---------------------- | ---------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| 行号索引 / 行首表      | `runner/syntax/lezer.ts`（`createLineLookup` / `createLineStarts`），经 `@/features/runner` 门面导出 | `extractComments` / `classifyBlock` / `useCommentTranslation` |
| 模型输出 JSON 数组解析 | `translation/prompt.ts` 的 `parseTranslationResponse`                                                | `translateSegments`（`parseTranslationArray` 就是它的别名）   |
| doc 判据               | `commentSyntax.ts` 的 `docRule` 槽（`markup` / `structural` / `null`）                               | `classifyBlock` 查表，**不得**写 `family === 'xxx'`           |
| 行级文本启发式         | `commentHeuristics.ts`                                                                               | `segmentBlock`（只管状态机）                                  |

**为什么行索引必须经门面**：`editor` → `features/runner/**` 的深导被 ESLint 防火墙拦死
（只放行 `index/store/types/api`）。门面不导出 → 只能抄一份，这正是当初三份副本的成因。

---

## 8. 性能：索引只建一次

`classifyBlock` / 段定位都吃行号与语法树位置。任何**在组循环里**扫源或遍历树的写法
都是 O(n²)。实测（同一实现、不同组数）：100 组 2.8ms → 400 组 22.1ms → 1600 组 215.6ms。

正确形态：`useCommentTranslation` 建一次 `lineStarts` + `declIndex`（声明节点按
`(from 升序, to 降序)` 排序的具名节点表），经 `ctx` 传给每个组。

排序键必须是 `to` **降序**：`package m` 里 `PackageClause(26,35)` 与关键字子节点
`package(26,33)` 同起点，让子节点排前会让二分命中关键字、doc 判定全面失效。

护栏不看墙钟（会抖），而是数构造次数（spy）+ 给一个「一旦访问就抛」的毒化树。

## 9. 测试取向

- 纯函数层（提取/分组/分段/分类/校验/重建/地址）→ **node 环境**，不碰 DOM。
- 渲染层 → jsdom。**四种模式都能在真实 `EditorView` 上断言**（`below` 也是 —— block widget 在 jsdom 下**确实会渲染**，早前「jsdom 不渲染 block widget」的结论是错把 CM 的 `RangeError` 当成了环境限制）。`createBelowWidgetForTest().toDOM()` 只用于断言 widget 产物，不能替代「装饰能否挂上编辑器」。
- 接线护栏用**静态断言**（读源文件）：译文数据不得成为 `useEditorExtensions` 的 props、不得出现在其 useMemo 依赖数组。这类回归运行时测不出（「本该存在的东西消失了」）。

### 夹具选择比断言更关键（本轮实证）

三条测试首版是**假绿**：

1. 「非首语句裸字符串不判 docstring」用了 `"stray string"`（单引号）→ 被「无三引号」分支拒绝，**根本没走到首语句判定**。改用 `"""stray"""` 后变异立刻能抓。
2. 「去重」用例在默认 token 预算下两段被**合并成一批**，「1 次请求」既可能来自去重也可能来自凑批。加 `tokenBudget: 1` 逼成逐段成批才有判别力。
3. 「示例引导行」用例里的代码行本身能被 `looksLikeCode` 判 code → 引导行机制是冗余路径。换成「不像代码的缩进行」后暴露了真 bug。

**判定准则**：写完用例后做变异（把实现改回缺陷版本），必须是红的。不红先怀疑夹具。

### 变异验证记录（本轮）

只报绿色不算完成——每条修复都做过「把实现改回缺陷版本，测试必须变红」的复核：

| 修复                             | 变异方式                                     | 变红用例                                                                    |
| -------------------------------- | -------------------------------------------- | --------------------------------------------------------------------------- |
| block 装饰改由 `StateField` 提供 | 把 block 装饰塞回 `ViewPlugin.decorations`   | 4 条（含 `RangeError: Block decorations may not be specified via plugins`） |
| 行索引 / 声明索引只建一次        | 忽略 `ctx.lineStarts`（每组重建）            | 1 条（spy 计数 41 ≠ 1）                                                     |
| 同上（树侧）                     | 忽略 `ctx.declIndex`（每组重建）             | 1 条（毒化树当场抛出）                                                      |
| `docRule` 进数据表               | go 的 `docRule` 改回 `null`                  | 6 条（4 条 Go doc 语义 + 数据表断言 + 索引复用）                            |
| 同上（禁止 `family ===`）        | 分类器改回 `family === 'go'`                 | 1 条（源码断言）                                                            |
| 行索引复用 runner 门面           | 撤掉门面导出 + 抄回私有实现                  | 3 条                                                                        |
| 复用 `parseTranslationResponse`  | 抄回私有副本                                 | 2 条（含函数对象身份断言）                                                  |
| 测试加载器迁出生产模块           | 塞回 `PARSER_LOADERS` + `extractFromSource`  | 1 条                                                                        |
| 启发式与状态机分离               | 把 `looksLikeCode` 塞回 `segmentBlock.ts`    | 1 条                                                                        |
| 失败 chip 单组重试（R6.6）       | 引擎忽略 `onlyAddresses`（作用域不收窄）     | 3 条（含「只请求命中段」）                                                  |
| 同上（控制器作用域）             | 忽略 `onlyGroups`（整文件重跑）              | 1 条                                                                        |
| 同上（合并语义）                 | `mergeCommentEntries` 退化为「返回本次结果」 | 3 条（含端到端点击重试）                                                    |
| 同上（chip 可点击）              | chip 不带 `data-comment-retry-group`         | 7 条                                                                        |
| 同上（事件回调）                 | 插件 `eventHandlers` 不调注册表              | 5 条                                                                        |
| 同上（规格透传）                 | `buildCommentDecorations` 丢 `groupKey`      | 6 条                                                                        |
| 同上（`ignoreEvent`）            | `InlineWidget.ignoreEvent` 改回 `true`       | 1 条（行内 chip 点击收不到事件）                                            |
| 同上（晚绑定）                   | 桥接改回「已有 view 才注册」                 | 1 条（视图挂载于挂载后、不重渲）                                            |

> **「晚绑定」那条是本轮实现过程中真踩到的缺陷**：首版注册表是 `WeakMap<EditorView, fn>`，
> 注册要求传入真实视图，而视图由子组件的 ref 回调创建 —— 挂载时 `current` 还是 `null`。
> 「视图出现必然触发重渲」这个假设并不成立（祖先被 `React.memo` 挡住时 props 全稳定），
> 于是注册永不发生，chip 点击毫无反应，编译/类型/渲染全绿。改成存 `{current}` 引用后
> 注册在挂载时必然发生，命中时才读 `current`。
>
> `ignoreEvent` 那条是**已有实现本就正确**（行内 widget 一直返回 `false`），本轮补上用例
> 把这份正确性钉住 —— 它是「chip 可点」能成立的前提，而此前无任何断言保护它。


---

## 10. 无会话执行与 hook 静音（2026-12-24 新增）

> 任务 `12-24-comment-translation-headless`：翻译不再每批建 agent 会话、不产生会话记录、
> 不触发 Neeko hook 通知。`TranslationTurn.run(prompt, signal)` 前端接口保持不变。

### 后端入口与生命周期

- 命令：`translation_run_once(req, runId) -> String` 与 `translation_cancel(runId)`（幂等）。
  `TRANSLATION_EVENT` / `translation_stream` 已双端删除（红线 5 镜像数保持一致）。
- 在途表 `RUNS`（同步 `Mutex`，不跨 `.await`）按 `runId` 注册 `oneshot::Sender`；重复 `runId`
  拒绝，未知 cancel 幂等成功。前端 `tauriTurn.ts` 用 `crypto.randomUUID()` 作 `runId`，
  `signal.aborted` 时调用 `translation_cancel(runId)` 并立刻 reject（200ms 轮询；
  `resolve` / `reject` / `abort` 各 settle 分支统一 `cleanup()` 清轮询定时器；**不订阅事件**）。
  取消导致的 turn reject 不计失败（pipeline / `translateSegments` 在 `signal.aborted` 时跳过
  失败登记，不会弹 transport 失败）。

### 路径选择（`agent/chat/translation/service.rs`）

| 条件 | 路径 |
| --- | --- |
| `command` basename 为 `claude`/`pi`/`codex`（含 `.exe`/`.cmd`）或 id 为 `claude-code`/`codex`/`pi` | headless 一次性执行（优先于 chat；`chat_enabled:false` 不禁掉） |
| `chat` 是 `Serve`（OpenCode）且未禁 chat | 临时会话：`ephemeral:true` → 固定 title `[neeko-translate]` + 会话级 deny 权限；登记 native id 静音；结束必 `cancel` + `DELETE` session |
| 其它可用 `chat`（自定义 ACP / mockAgent） | 回退 `adapter_for(...).create` 跑单 turn（不经 `AgentChatBridge`/live-sessions），登记 native id 静音，结束后 `cancel` |
| 其它 | `Unsupported` |

- Headless argv（prompt 一律 **stdin**，不拼 shell，避免 Windows 32K argv 上限）：
  - claude：`-p --no-session-persistence --output-format text --permission-mode dontAsk --disallowedTools ...`
    （**禁止 `--bare`**——会禁用 OAuth/keychain）；
  - pi：`-p --no-session --no-tools`；
  - codex：`exec --ephemeral --skip-git-repo-check --sandbox read-only --color never --json -c notify=[] ... -`
    （解析 stdout JSONL 的 `item.completed[item.type=agent_message].text`，`turn.failed` 报错）。
  - `modelId` 非空追加 `--model` / `-m`；用户 env 经 `resolved_chat_env()` 解析 `!VAR`；
    过滤全部 `AMBIENT_KEYS` 并注入 `NEEKO_HOOK_SILENT=1`、**不注入** `NEEKO_SESSION_ID`。
  - 取消/120s 超时走 `core::exec::run_stdin_cancellable`（强制 `kill_tree`）杀进程树。
- OpenCode 扫描过滤：`v1`/`v2` 列表与单条 meta 查询都按
  `common::agent::translation::is_opencode_translate_title`（仅前缀 `[neeko-translate]`）过滤，
  旧会话或来不及 DELETE 的残留不进 History；标题中段含该串的普通会话不受影响。

### Hook 静音双保险

1. **源头**：`common::identity_env::NEEKO_HOOK_SILENT`（加入 `AMBIENT_KEYS`，默认子进程剥离）；
   headless 显式传 `=1`。5 个自家模板在 HTTP 出口顶部检查 `=== "1"` 直接返回
   （`neeko-report.mjs` 在读 stdin 前返回；pi/omp 的 `post` 与 `syncSessionName` 两处都有）。
2. **服务端兜底**：`translation/mute.rs` 的有界 FIFO `MuteRegistry`（上限 2048）登记临时会话
   native id；`hooks/ingest/dispatch.rs::via_blocking_pool` 在进阻塞池前丢弃
   「`hints.neeko_session_id` 以 `tr_` 开头」或「`agent_session_id` 在静音集合」的事件 ——
   对未更新的旧 shim 与共享 `opencode serve` 插件同样生效。

### 可选 agent 判据（前端）

`isTranslatableAgent` = `enabled !== false && (headlessProfile || (chat && chat_enabled !== false))`。
`command` basename 命中 `claude`/`pi`/`codex` 或 id 为 `claude-code`/`codex`/`pi` 即具备 headless
profile；`gemini`/`qoder` 等既无 profile 又无 chat 的 agent 仍不显示。

### 变异验证（本轮实测，改坏 → 红 → 还原）

| 变异 | 变红用例 |
| --- | --- |
| Claude `base_args` 去掉 `--no-session-persistence` | `profile::tests::claude_args_are_sessionless_and_never_bare` |
| `is_suppressed_hook` 去掉 `tr_` 前缀分支 | `mute::tests::production_gate_suppresses_tr_prefix_hooks` |
| OpenCode v1 / v2 扫描过滤删掉 | 各自 `hides_neeko_translate_sessions_from_history` |
| `tauriTurn.ts` abort 不调用 `cancelTranslationRun` | `tauriTurn.test.ts`「signal.aborted 时调用 translation_cancel」 |
