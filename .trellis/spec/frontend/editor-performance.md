# 编辑器性能契约（WKWebView / CodeMirror 6）

> 来源：2026-12 编辑器高 CPU 治理（任务 `12-16-perf-main-thread-audit` T1–T3 + RC5）。
> 配套护栏：`tools/guards/checks/check_editor_perf_contracts.py`
> 自动基准：dev-only `window.__neekoPerfBench()`（`src/dev/editorPerfBench.ts`）

## 为什么有这份文档

编辑器把四类不同频率的事件（指针移动 / 选区 / 文档编辑 / 后台派生）汇入同一条
CodeMirror 事务总线，任何一条链上的「同步重活 / 裸定时器 / 强制布局读 / 昂贵的
WKWebView CSS」都会按事务数或按帧被放大成 70%+ CPU，而且**只在真实 WKWebView 上出现**
（jsdom / 单测测不出来）。这份文档把踩过的坑固化成可执行契约：新代码违反时
`pnpm check:quick` 的 `check_editor_perf_contracts` 直接红。

---

## 四条契约

### 1. 事件分级：指针/悬停不进 CM 事务总线

- **原则**：CM `dispatch` 只承载「状态真的变了」的事务。没有效果的事务（空 effect /
  无变化）禁止 dispatch —— 每次 dispatch 会唤醒全部 updateListener / ViewPlugin。
- **反例（T1）**：`clearLinkHighlight` 在没有高亮时仍 dispatch 清空 effect，导致每次
  mousemove 触发 `HoverPlugin.update` 的 20ms 重试 → `textDocument/hover` 请求风暴。
- **做法**：入口先判存在性（读 StateField/decorations 是否非空）再 dispatch；
  高频外部事件（pointermove、scroll、selection）先在数据层短路。

### 2. 派生工作统一调度：只允许 `postEditScheduler` / `trailingDebounce`

- **原则**：编辑停顿后的派生请求（LSP didChange / 语法重算 / hierarchy documentSymbol +
  implementation / blame / diff）必须登记到**每视图唯一**的
  `postEditSchedulerFor(view)`：
  - 单定时器、按到期时间排期、priority 排序（10 LSP 同步 / 20 语法派生物 / 30 hierarchy）；
  - latest-wins；`unschedule` 可取消；`schedule(id, delayMs?)` 可覆盖本次窗口；
  - 默认窗口 `POST_EDIT_WINDOW_MS = 300`；hierarchy **编辑触发**用
    `HIERARCHY_LENS_EDIT_IDLE_MS = 1000`（人类打字词间停顿常 >300ms，否则每停一次就
    重跑一轮 LSP 查询）。
  - 非编辑触发的通用尾随防抖（如 `git-changed` 驱动 blame/diff）走
    `trailingDebounce`（带 cancel）。
- **禁止**：在 `src/features/editor/**`、`src/features/lsp/**` 新增裸 `setTimeout` /
  `setInterval` 做防抖/轮询。白名单在护栏 `TIMER_ALLOWLIST`（调度原语、生命周期状态机、
  LSP 基础设施、UI 计时器），新增必须写明原因。
- **IME 组字**：组字期不触发发布/派生，由 `editorComposition` gate 延后，settle 后补一次；
  不得绕过 `isEditorCompositionActive` / `isEditorCompositionUpdate`。
- **自动补全去抖位置**：打字触发的补全延迟只走 `autocompletion({ activateOnTypingDelay })`
  （`COMPLETION_DEBOUNCE_MS = 120`），**禁止在 completion source 内再套自持定时器延迟**——
  `CompletionContext.state/pos` 是 source 调用那一刻的快照，延迟期间继续输入会让服务器按
  新文档返回 `textEdit.range`、结果仍按旧文档换算（`completionResultRange`），autocomplete
  映射时抛 `Position N is out of range for changeset of length M`（2026-12-19 实证，回归
  `lspCompletionCoordinateAlignment.test.ts`）。

### 3. 发布合帧 + 等值短路 + 可见性门（视图 → 外部）

- **原则**：视图状态（scroll/selection 快照、状态栏光标、选区工具栏几何、hierarchy
  光标提示）到外部（zustand store / React setState）的发布必须满足：
  - **rAF 合帧**：一帧最多发布一次（`createFramePublisher`）；一帧内多次事务只累积标记。
  - **等值不写**：同一值不重复写 store / setState（store 侧 + publisher 上一轮值比较）。
  - **可见性门**：非活动 / 未挂载 / `!dom.isConnected` 不发布、不拉 blame/diff；恢复可见后由
    后续事务重新排队。
  - **组字期整体延后**：交给 `onEditorCompositionSettled` 补发。
  - **发布不读布局**：`saveSnapshot` 的 `scrollTop` 来自 scroll 事件缓存（+ 恢复回调），
    不再在 rAF flush 里读 `clientHeight/scrollHeight/scrollTop`。
- **禁止**：在 `EditorView.updateListener.of(...)` 回调体内直接读布局属性
  （`coordsAtPos` / `getClientRects` / `getBoundingClientRect` / `clientHeight` /
  `scrollHeight` / `scrollTop` 等）—— 强制同步布局会按事务数放大（护栏 R1.2 机器校验）。

### 4. 布局读与 WKWebView CSS 陷阱

- **原则**：布局读（`getClientRects` / `coordsAtPos` / `scrollTop` 等）只允许出现在
  非热路径（恢复、measure 阶段、交互动作）；热路径里必须持有缓存值或在 rAF 之后。
- **WKWebView 实测案例（RC5）**：CodeMirror base theme 的
  `.cm-gutter { min-height: 100% }` 落在 `.cm-gutters`（flex 行、`height:100%` +
  内联 `min-height=内容高度px`）的 flex 列上 → WKWebView 对百分比 min-height 的
  嵌套 flex 列每次内容重排都做**多遍布局**：
  - 75 行 Go 文件打字：单次强制布局 **13ms**；隐藏 `.cm-gutters` → **2ms**；
    `.cm-gutter { min-height: 0 }` → **2ms**；
  - 打字每键触发 ~2–3 次布局 → CPU 峰值 ~70%；修复后峰值 ~20%。
  - 修复：`src/styles/components/editor.css` 的
    `.cm-editor .cm-gutter { min-height: 0 !important; }`（CM 运行时样式不在 `@layer` 内，
    必须 `!important`）；列由 flex `align-items: stretch` 拉满，外观/点击区不变。
    护栏锁住该规则（R1.3）。
- **已排除/不要照抄的**：
  - `contain: layout style paint` 加在编辑器/包装层**无收益**（实测 15ms 不变）；
  - 切换 `font-family: monospace` 无收益；隐藏 `.cm-layers` 无收益；
  - 不要给 `.cm-scroller` 加 `will-change: transform`（巨型纵向 spacer 提合成层，
    内存/文字栅格风险）；
  - `-webkit-overflow-scrolling: touch` 桌面无意义。
- **CM base theme 覆盖**：编辑器尺寸/布局类覆盖走 `@layer components` + `!important`；
  样式提交前跑一次自动基准确认 `lineTextMutationLayout` 不回归。

---

## 自动基准 `__neekoPerfBench()`（dev-only）

```js
// 打开一个文件、光标进编辑区；Console：
await __neekoPerfBench()
```

约 5s 后自动打印 `[perf-bench] result` JSON（不依赖人工打字；自动 `view.dispatch` 插入/
删除并还原文档，使用 `EXTERNAL_DOC_CHANGE` 注解不标脏）：

- `cleanCoordsAtPos`：布局干净时 `coordsAtPos`（应 ≈0）
- `lineTextMutationLayout`：**gutter 回归探针** —— 直接改 `.cm-line` 文本节点后的强制布局耗时
  （健康值 **≤3ms**；>6ms 说明 gutter/WKWebView 布局回归）
- `dispatchCycles`：`dispatchJs` / `coordsAtPos`（复刻 drawSelection measure 强制布局）
- `typingLoop`：20 次 ×120ms 自动打字；`dispatchJs`（健康 ≤8ms）、`coordsAtPos`（≤8ms）、
  `frameLayout`（≤6ms）

模块隔离：`src/dev/editorPerfBench.ts` 只能由 `src/app/debugBridge.ts` 在
`import.meta.env.DEV` 下动态 import（护栏 R1.4，生产包不含该模块）。

> 自动基准是**诊断/回归工具**，不进 CI 计时（CI 无 WKWebView，jsdom 无布局）；
> CI 由护栏 + 单测（调度计数、发布次数、gutter CSS 规则）兜底。

---

## 新增编辑器扩展 / hook / CSS 自查清单

- [ ] 入口事件是否会在无状态变化时 dispatch？（空 dispatch = 禁止）
- [ ] 编辑后派生是否走 `postEditScheduler`（或 `trailingDebounce`）？是否带可见性门？
- [ ] 发布到 store/React 是否经 `framePublisher`（一帧一次、等值短路）？
- [ ] updateListener / rAF flush 内是否读了布局属性？（禁止）
- [ ] IME 组字期是否延后、settle 后补一次？
- [ ] 新增 CSS 是否碰了 CM base theme 的 flex/百分比高度/contain？（改了就跑 `__neekoPerfBench()`）
