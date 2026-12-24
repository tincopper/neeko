# 优化代码注释翻译体验：渐进翻译、译文恢复、失败诊断与选区翻译

## Goal

改进代码编辑器内注释翻译（`src/features/editor/comment/`）的使用体验：

1. **渐进式翻译**：不再整文件一次性返回，按注释组/段逐步翻译并即时渲染，翻译中的注释组显示加载动画；
2. **译文缓存与恢复**：切换 tab、重新打开文件或重启应用后，自动恢复已有译文，不重复请求模型；
3. **失败可排查**：保留失败段原文、失败类型/原因、原始模型响应摘要及运行上下文，可在 UI 中查看/复制并输出结构化日志；
4. **选区翻译**：在编辑器选区工具条/面板中新增「翻译」入口，只翻译选区范围内的注释组，并与现有译文合并。

核心约束保持不变：译文只存在于编辑器装饰层，**不写源文件**；注释中的代码/围栏段**永不翻译**；不新增 Rust 命令，复用现有持久化段缓存。

## Background and confirmed facts

- 注释翻译管线：`extractComments → groupComments → classifyBlock → segmentBlock → translateSegments → rebuildBlock → setCommentTranslations → commentView`。
- 当前 `runCommentTranslation` 等引擎全部完成后才产出 entries；`useCommentTranslateActions` 只在结束时 `push` 一次，编辑器内只有头部按钮的 `Loader2` 旋转，没有逐组进度或加载态。
- `FileViewer` 采用 T4 策略：非活动 tab 卸载 `EditorView`。`useEditorDocSync` 的 `EDITOR_STATE_FIELDS` 只序列化 `history`，`commentTranslationField` 随之丢失；`CommentTranslationButton` 卸载后 `total/done/failed` 状态也归零。
- 段级译文缓存已持久化到 SQLite（`comment-i18n`，键为 `profileVersion | targetLanguage | address`），跨文件/跨重启可用，但重新打开文件时没有任何自动回填逻辑。
- 引擎已产出 `failureReasons` / `failureKinds`（`validation` / `transport`），但未保留原始模型响应或失败段上下文；`validation` 失败只在 chip 上显示短原因，`transport` 失败只通过通知展示首个原因。
- 选区工具条 `SelectionToolbar` / `SelectionAiPanel` / `SelectionAiTrigger` 当前只有 `Ask AI` / `Explain` / `Review` / `Fix` / 复制 / 关闭；注释翻译没有按选区收窄的入口。
- 性能契约（`.trellis/spec/frontend/editor-performance.md`）禁止在 `src/features/editor/**` 新增裸 `setTimeout` / `setInterval` 做防抖/轮询；禁止把高频译文数据接入 `useEditorExtensions` 的 `extensions` 依赖（会触发 `reconfigure` 丢弃 lint 扩展）。
- 组件体积 ratchet：`FileEditor.tsx` 当前 300 行、`FileEditorView.tsx` 260 行、`EditorHeader.tsx` 265 行，新增逻辑必须控制在这些红线内（优先抽新文件/hook/context）。

## 已确认决策（用户 2026-12-23）

| # | 决策 | 对设计的影响 |
| --- | --- | --- |
| **U1** | 不必整文件一次性翻译，**一段一段进行翻译** | 引擎按注释组（或组内 token 批次）渐进产出，控制器增量推送 entries；未完成组显示加载动画 |
| **U2** | 缓存译文，**切 tab / 重新打开文件后仍能显示** | 以现有持久化段级缓存为唯一事实源，打开文件/视图就绪时做 cache-only 回填；不新增 entries 镜像存储 |
| **U3** | 选区翻译指**翻译选区范围内的注释**（不是任意选中文本） | 控制器按选区行范围过滤注释组，复用现有分类/分段/校验/缓存管线 |
| **U4** | 失败排查需要 **UI 可查看/可复制详情 + 控制台日志** | 引擎保留失败详情（含原始响应摘要），hook 输出结构化日志，编辑器头部提供失败详情入口/对话框 |

## Requirements

### R1 渐进式翻译与翻译中动画

- R1.1 引擎 `translateSegments` 支持增量产出：缓存命中段先产出，随后每批（优先按注释组边界分批）完成后产出该批的最终结果；不得等到全文件所有批结束才产出。
- R1.2 控制器 `runCommentTranslation` 提供增量回调（如 `onUpdate`），按组聚合/重建 entry：某组全部可翻段 settled 后产出该组最终 entry；未 settled 的组在普通翻译中产出 `pending` 状态条目。
- R1.3 编辑器渲染层识别 `pending` 条目：在 `below` / `inline` 模式下显示加载占位动画（`hover` 模式至少提供「翻译中」提示）；`off` 模式不显示。CSS 动画使用现有设计 token，并尊重 `prefers-reduced-motion`。
- R1.4 停止（abort）时保留已完成组的结果，移除所有 pending 占位；不残留永久 spinner/动画。
- R1.5 单组重试、整文件重翻译、选区翻译都走同一渐进路径；`mergeCommentEntries` 的「作用域内替换、作用域外保留」语义保持。
- R1.6 进度统计（头部按钮 tooltip/aria）在渐进过程中更新，结束时口径与现有段级计数一致（`requestedSegments` / `translatedSegments` / `failed`）。

### R2 译文缓存与恢复

- R2.1 切换 tab 后切回、关闭 tab 后重新打开同一文件、重启应用后重新打开同一文件，只要段级缓存命中且文件内容未变，译文自动显示，**不调用模型 turn**。
- R2.2 恢复通过 `runCommentTranslation` 的 `cacheOnly` 模式（或等价机制）完成：重新提取/分组/分段并查询现有持久化缓存；不新增 entries 级持久化副本。
- R2.3 文件内容变化时，只有内容哈希未变的注释段命中缓存；已改/已删段不显示旧译文；位置按当前文档重新计算。
- R2.4 恢复后头部状态（已有译文、计数）正确反映缓存命中情况；若部分段未命中，用户点击翻译时缓存命中的组立即显示，只请求缺失段。
- R2.5 恢复不得与正在进行的翻译/选区翻译竞争：过期恢复结果不得覆盖新结果；`autoWarm` 开启时仍按配置自动翻译缺失段。

### R3 翻译失败诊断

- R3.1 引擎为每个失败段保留结构化诊断：address、失败类型（`validation` / `transport`）、原因、原始模型响应摘要（截断并标注）、尝试次数（含 strict 重试）；`transport` 错误保留错误消息。
- R3.2 控制器结果补充失败详情列表（含所属组 `groupKey`、行范围、失败段原文），并透传现有 `failureReasons` / `failureKinds` / `failedAddresses` 以保持兼容。
- R3.3 编辑器头部在有失败时提供可发现的详情入口；打开后展示运行上下文（文件、目标语言、agent/model、profile）与逐条失败详情，支持单条/全部复制。
- R3.4 每次翻译结束（含部分失败）向控制台输出结构化诊断日志（至少 `filePath`、`targetLanguage`、`agentId`、`modelId`、`profile`、失败列表）；无失败时不刷日志。
- R3.5 现有失败 chip 行为不回退：`validation` chip 点击仍只重试该组；`transport` 失败仍通过通知中心汇总上报；通知/详情不得把自由文本 reason 反推类型。

### R4 选区翻译

- R4.1 选区工具条（胶囊）与展开面板中提供「翻译」入口；仅在可编辑且语言支持注释翻译时显示/可用。
- R4.2 点击后只翻译与选区行范围相交的注释组，不翻译选区外注释；选区没有可翻译注释时不发模型请求并给出明确反馈。
- R4.3 选区翻译与现有译文合并：选区外的已有译文保持不变，选区内按组替换/更新；缓存写入照常生效。
- R4.4 选区翻译复用渐进产出与加载动画（仅选区内组显示 pending）；翻译进行中重复触发应被阻止或返回明确错误。
- R4.5 翻译入口与现有 Ask/Explain/Review/Fix/复制动作互不破坏；关闭/收起工具条的焦点与选区语义保持。

### R5 跨层约束与回归保护

- R5.1 译文数据仍只通过模块级 `StateField` + `StateEffect` 推送；不得把译文/翻译状态接入 `useEditorExtensions` 的 `extensions` 依赖。
- R5.2 不在 `src/features/editor/**` 新增裸定时器做防抖/轮询；遵守编辑器性能契约与组件体积 ratchet。
- R5.3 不修改源文件字节（AC15）；注释中的 `code` / `fence` 段永不进入 prompt（U2 铁律）。
- R5.4 不新增 Rust 命令 / Tauri capability；持久化继续走现有 `PersistentKeyValueStore` + SQLite cache port。
- R5.5 复用现有共享缓存单例与 `parseTranslationResponse` 等单一实现，不写第二份。

## Acceptance Criteria

- [ ] 多注释组文件翻译时，先完成的组在其余组完成前就显示译文；未完成组显示加载动画；停止后已完成结果保留、动画消失。
- [ ] 翻译过程中头部按钮/进度反映渐进计数；结束时统计与段级口径一致。
- [ ] 切 tab 再切回、关闭后重开文件、重启应用后重开文件：已有译文自动显示且模型 turn 零调用；修改过的注释不显示旧译文。
- [ ] 部分缓存命中时，点击翻译只请求缺失段；缓存命中组立即出现。
- [ ] 失败时 UI 可打开详情查看失败段原文、类型、原因、原始响应摘要、agent/model/语言/文件上下文，并可复制；控制台有结构化日志；现有 chip/通知行为不回退。
- [ ] 选区工具条/面板的「翻译」只翻译选区范围内注释；选区外译文保留；无注释选区给出反馈且零模型请求；选区翻译有渐进加载动画。
- [ ] 既有注释翻译测试与新增测试全绿；`pnpm check:quick` 收尾通过（含编辑器性能/组件体积/导入防火墙等护栏）。

## 子任务地图

| 顺序 | 子任务 | 交付物 | 依赖 |
| --- | --- | --- | --- |
| 1 | `12-23-01-comment-translation-progressive` | 渐进式引擎/控制器/渲染 + pending 加载动画；为后续子任务提供增量结果与作用域合并契约 | 无（先做） |
| 2 | `12-23-02-comment-translation-restore` | 视图就绪后的 cache-only 回填、头部状态恢复、与翻译竞争保护 | 依赖 1 的 `cacheOnly` / 渐进入口 |
| 3 | `12-23-03-comment-translation-diagnostics` | 引擎失败详情、诊断日志、头部失败详情对话框与复制 | 依赖 1 的增量结果/失败事件 |
| 4 | `12-23-04-comment-translation-selection` | 选区工具条/面板「翻译」入口、范围过滤、共享翻译控制器接线 | 依赖 1 的作用域合并与加载动画 |

父任务不直接实现业务代码；持有源需求、子任务关系、跨子任务验收与最终集成检查。执行顺序以各子任务 PRD/implement.md 为准。

## Out of Scope

- 把译文写回源文件或新增复制译文之外的导出形态。
- 翻译注释中的代码/围栏段；翻译字符串字面量/标识符。
- 翻译选中的任意普通文本（非注释）。
- 新增 entries 级持久化镜像存储、自建翻译缓存替代 SQLite 段缓存。
- 修改文档翻译（`translation/` 文档视图）的既有行为；共享纯函数只做向后兼容扩展。
- 新增 Rust 命令、IPC 事件或 Tauri 权限。
