# T5 Design — 护栏 + 自动基准 + spec

## 护栏设计（`check_editor_perf_contracts.py`）

- 模块级 `GUARD = Guard(id="check_editor_perf_contracts", scopes=(...), docs=".trellis/spec/frontend/editor-performance.md", fix_hint=...)`；
  `check(ctx) -> GuardResult`，纯函数拆分便于单测（脚手架同 `check_font_family_guard.py`）。
- **判据 1 裸计时器**：
  - 扫 `src/features/editor/**/*.ts(x)`、`src/features/lsp/**/*.ts(x)`，排除 `__tests__`/`*.test.*`；
  - 正则 `\b(setTimeout|setInterval)\s*\(`（剥注释/字符串避免注释误报）；
  - 白名单（相对路径，注释原因）：`postEditScheduler.ts`、`trailingDebounce.ts`、`framePublisher.ts`
    （调度原语）、`editorComposition.ts`、`useEditorDocSync.ts`（生命周期状态机）、
    `lspCompletionDebounce.ts`（请求级去抖）、`idleRefCountedCache.ts`、`requestTracker.ts`（LSP 基础设施）、
    `EditorGroupLayout.tsx`、`searchPanel.ts`、`navigateCaret.ts`、`tauriTurn.ts`（UI/非编辑派生）。
  - 新增任何派生链须用 `postEditScheduler` / `trailingDebounce`，否则 CI 红。
- **判据 2 updateListener 布局读**：
  - 扫全 `src/**/*.ts(x)`（非测试）；找 `updateListener.of(` 后用括号计数提取参数文本直到匹配 `)`；
  - 剥注释/字符串后匹配布局读标识符列表；
  - 当前基线通过（逐个核过：viewStatePublisher 的 `coordsAtPos` 在 flush 函数内、不在
    updateListener 回调体里；`useEditorViewSnapshot` 的 scrollTop 在 scroll 事件监听器内）。
- **判据 3 gutter 契约**：读 `src/styles/components/editor.css`，正则匹配
  `.cm-editor .cm-gutter { ... min-height: 0 !important ... }`。
- **判据 4 基准隔离**：扫 `src/**/*.{ts,tsx}`（除 `src/app/debugBridge.ts`、`src/dev/**`、测试）
  禁止静态 `import` / `export from` / `require` 指向 `dev/editorPerfBench`（或 `./devPerfBench`）。

## 自动基准（`src/dev/editorPerfBench.ts`）

- 从 T3 调查期临时脚本收敛：删除一次性 A/B（contain/字体/gutter 列变体），保留：
  `env`、`cm`（editors/lines/spans/gutterEls）、`pageDirtyLayout`、`cleanCoordsAtPos`、
  `lineTextMutationLayout`（核心回归探针：gutter 修复后应 ~2ms，>5ms 即回归）、
  `dispatchCycles`、`typingLoop`（`dispatchJs` / `coordsAtPos` / `frameLayout`，20×120ms）。
- `installEditorPerfBench()` 挂 `window.__neekoPerfBench`；`debugBridge` 在
  `if (import.meta.env.DEV)` 里 `void import('@/dev/editorPerfBench').then(...)`。
- 文档：spec 写清运行方式（打开文件 → Console `await __neekoPerfBench()` → 读 JSON 阈值）。

## 风险

- 护栏误报：白名单显式 + 单测覆盖；新增合法裸 timer 需走白名单并注释原因。
- ws 正则解析 updateListener 回调：对一层嵌套括号做计数，提取不到则跳过不报错（不制造假红）。
