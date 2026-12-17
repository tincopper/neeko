# T7 渲染与动画合成收口

> 父任务：`.trellis/tasks/12-16-perf-main-thread-audit`（对应审计 `analysis.md` §B/§E）

## Goal

按审计结论收口渲染层常驻开销与动画合成成本，降低基线 CPU（无交互时）与流式输出抖动。

## Requirements

- R1 `live-dot-running`（`src/styles/motion/animations.css:63-68`）box-shadow 无限动画
  改为**合成属性动画**（transform/opacity 伪元素环），不改变五状态形状/颜色语义；
- R2 默认开启 GPU 渲染器（探测通过时），或明确记录不开启的原因（审计 §B3）；
- R3 流式 markdown 输出节流 / 轻量渲染（审计 §A4）；
- R4 拖拽 rAF 节流（§A7）、`transition: all` 清理（§B2）、滚动条监听（§B4）、
  2s 日志轮询（§B5）逐项确认并处理；
- R5 每项配可验证断言/测试或明确手工复测记录。

## Acceptance Criteria

- [x] `live-dot-running` 改为伪元素 `transform/opacity` 合成动画（`animations.css`）；样式测试 `renderPerformance.test.ts` 断言无 box-shadow 关键帧
- [x] GPU 默认策略：`DEFAULT_CONFIG.terminalGpuAcceleration = true`（WebGL 不可用由 `applyRenderer` 回退 Canvas，显式关闭仍保留）；`appConfigNormalize.test` 覆盖
- [x] 流式 markdown 轻量渲染：`MessageContent streaming` 纯文本分支跳过 markdown/highlight 解析，`MessageList`/`AgentChatTabView` 透传；`MessageContent.test` 断言 streaming 零 markdown 解析
- [x] 其余小项：A7 拖拽 rAF 节流（`rafThrottle` + `useDragResize`/`TaskConsolePanel`/`SplitLayout` + 单测）、B2 `agent.css` 7 处 `transition: all` 清理（全仓 CSS 无 `transition: all` 断言）；B4/B5 结论见下
- [x] `pnpm check:quick` 通过（47 条护栏）

## Notes — R4 未纳入本任务的两项结论

- **B4 滚动条监听（`shared/utils/scrollAutoHide.ts`）**：当前为 document capture scroll + 每元素 3s timer，
  仅增删 `.is-scrolling` class；实测未造成主线程大头，且收紧/改 CSS `:hover` 会与 xterm 自绘滚动条
  `scroll-idle` 双机制交互（需真机验证可见性）。**结论：保留现状，后续若 Timeline 指向滚动容器再单独处理。**
- **B5 2s LSP 日志轮询（`TaskConsolePanel`）**：`LSP_LOG_POLL_MS = 2000` 轮询 `lsp_get_server_logs`；
  本轮 T6 已把该命令异步化（阻塞池 + 500 条/字节预算），2s 轮询对主线程影响已可控。
  改长轮询/增量拉取需要后端新增日志订阅命令（跨栈协议变更），**单独立项**。
