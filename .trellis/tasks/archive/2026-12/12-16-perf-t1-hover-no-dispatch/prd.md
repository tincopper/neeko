# T1 事件分级：hover / 链接高亮不进 CodeMirror 事务

> 父任务：`.trellis/tasks/12-16-perf-main-thread-audit`（analysis.md §A / 根因 RC1、RC3）
> 顺序：**先行**（T2/T3 可并行，但 T1 改动最小、可立即验证）。

## Goal

把「指针移动（非状态事件）」从 CodeMirror 事务总线里逐出，并断掉由它触发的
`HoverPlugin` 20ms 重试 → `textDocument/hover` 请求风暴。目标是让「鼠标在编辑区内移动」
不再产生任何事务、不再放大 LSP 请求。

## 根因证据（修改前请先读）

1. `src/features/lsp/hooks/useLspLinkHighlight.ts:100-108`：`mousemove` 在**没有按 Cmd**时
   也无条件 `clearHighlight(view)` → `view.dispatch({effects: setLinkDeco.of(Decoration.none)})`
   （`clearHighlight` 在 `:23-25`）→ 每次指针移动 = 一次完整 CM update 周期。
2. `node_modules/@codemirror/view/dist/index.js:10718-10724`（`HoverPlugin.update`）：
   只要 hover 请求在飞（`pending`），**任何** view update 都会把 `startHover` 排到 20ms 后
   → `lspHoverExtension.ts:152-172` 再发一次 `textDocument/hover`（`invoke('lsp_transport')`）
   → 又产生 update → 自持循环（~50 req/s）。
3. 每次事务还会触发所有 gutter 的 `markers(view)` 全量重算（见 T2）与
   `viewStatePublisher` 的发布链（见 T3）。

## Requirements

- R1 `mousemove`（无 Cmd/Ctrl）与 `mouseleave` 时：**只有当前确实存在下划线高亮**才
  `dispatch` 清空；无高亮时零 dispatch（纯 no-op）。
- R2 触发状态（是否已高亮）必须用**扩展实例内的闭包变量/ref** 跟踪（每次
  `useMemo` 重建一份），不使用 React state（不能引起 re-render）。
- R3 保留既有行为：
  - Cmd/Ctrl + hover 的 150ms debounce、latest-wins、probe 去重（`getOrFetchDefinition`、
    `sharePendingWithinMs`）不变；
  - 高亮出现/消失的 DOM/装饰外观不变（`.cm-lsp-link`）；
  - `clearLinkHighlight` 对外导出签名不变（`src/features/lsp/index.ts:20`）。
- R4 同步审查 `EditorView.domEventHandlers` 的其它 `mousemove` / hover 用法（`lspHoverExtension`
  的 `hoverTooltip` 是 CM 内建路径，不改语义；但若存在同样的每 move dispatch 必须一并清零）。
- R5 TDD：先写失败测试（记录 `view.dispatch` 调用次数），再改实现。

## Acceptance Criteria

- [x] 无 Cmd 的 `mousemove`：**0 次** `dispatch`（回归测试断言 spy 调用数为 0）
- [x] 有高亮后第一次非 Cmd `mousemove`：1 次清空；随后继续移动：0 次
- [x] `mouseleave` 在无高亮时：0 次 `dispatch`；有高亮时：1 次
- [x] Cmd+hover 行为回归（现有实现测试 + 新增测试）：高亮出现/切换/清除路径正常
- [x] 手工验证：打开大文件在编辑区内晃鼠标，CPU 不再飙升；Web Inspector Network 不再
      出现 `lsp_transport` 高频循环（应只在鼠标停住 ≥300ms 后出现 1 次）
- [x] `pnpm check:quick` 通过
