# T5 性能契约、护栏与自动基准

> 父任务：`.trellis/tasks/12-16-perf-main-thread-audit`
> 第一性原理：让「性能正确性」成为确定性门禁（违反即 check:quick 红），不再依赖事后人工剖 Timeline。

## Goal

把 T1–T3 与 RC5 的教训固化为止损机制：
1. 编辑器性能契约（事件→事务→调度→发布→布局）写进 spec 并可机器校验；
2. guards 框架新增 `check_editor_perf_contracts`，扫出违反契约的新代码；
3. 把本次临时的自动基准正式化为 dev-only `window.__neekoPerfBench()`（不进生产包），
   供改编辑器 CSS/扩展后一键复测；含回归守卫锁住 `.cm-gutter` 布局修复。

## Requirements

- R1 新增护栏 `tools/guards/checks/check_editor_perf_contracts.py`（+ tests，注册即生效）：
  - R1.1 **禁止裸防抖**：`src/features/editor/**` 与 `src/features/lsp/**` 生产源码（排除测试）
    禁止 `setTimeout`/`setInterval`（白名单登记：调度/状态机/UI 计时器，注释原因）；
    编辑派生链必须走 `postEditScheduler` / `trailingDebounce`。
  - R1.2 **updateListener 内禁止布局读**：解析 `updateListener.of(...)` 回调体，禁止出现
    `coordsAtPos|getClientRects|getBoundingClientRect|clientHeight|scrollHeight|scrollTop`
    （剥注释/字符串；跨行括号匹配）。
  - R1.3 **WKWebView gutter 契约**：`src/styles/components/editor.css` 必须存在
    `.cm-editor .cm-gutter { min-height: 0 !important }`（防回归到 70% CPU）。
  - R1.4 **基准隔离**：`src/dev/editorPerfBench.ts` 只能被 `src/app/debugBridge.ts` 在
    `import.meta.env.DEV` 分支动态 import，禁止静态 import 进生产包。
- R2 正式化 `src/dev/editorPerfBench.ts` + `window.__neekoPerfBench()`：
  - 只保留有效 probe：环境/cm 指标、`cleanCoordsAtPos`、`lineTextMutationLayout`（gutter 回归
    探针）、`dispatchCycles`、`typingLoop`（dispatchJs/coordsAtPos/frameLayout）；
  - 零人工打字、自动还原文档（`EXTERNAL_DOC_CHANGE` 注解不标脏）；
  - 由 `debugBridge` 在 DEV 下懒加载安装（生产 tree-shake，不进 tauri 包）。
- R3 新增 spec `.trellis/spec/frontend/editor-performance.md` 并在 `index.md` 登记：
  契约四条（事件分级 / 统一调度 / 发布合帧+可见性门 / 布局读与 WKWebView CSS 陷阱）、
  RC5 案例（gutter min-height 实测数据）、基准使用方法与读法。
- R4 TDD：护栏纯函数/解析器配 guard tests（种违规必须被抓、合规不误报、空扫描报 0）；
  `pnpm check:quick` 全绿。

## Acceptance Criteria

- [x] `check_editor_perf_contracts` 注册进 guards，`pnpm check:quick` 包含并通过
- [x] 护栏自测（tools/guards/tests）覆盖四条判据的正例/反例
- [x] `window.__neekoPerfBench()` 可从 dev console 调用并输出结构化 JSON（零人工打字）
- [x] spec 文档落盘并登记 index
- [x] 全量 `pnpm check:quick` 通过
