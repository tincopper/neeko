# T7 Design — 渲染与动画合成收口

- **R1 `live-dot-running`**：`animations.css` 的 `box-shadow` 关键帧改为伪元素圆环
  （`::after` 绝对定位 + `transform: scale` / `opacity` 关键帧，合成层零主线程重绘）；
  类名与语义不变（`SessionStatusIcon` 的 `live-dot-running` 保留）；样式测试锁住无 box-shadow 动画。
- **R2 GPU 默认**：`DEFAULT_CONFIG.terminalGpuAcceleration = true`；strategies 缺失回落 `?? true`；
  `applyRenderer` 已做 WebGL 可用性探测（不可用自动回退 Canvas）；用户显式 false 仍尊重。
- **R3 流式 markdown 轻量渲染**：`AgentChatTabView` 把 `streaming` 透传 `MessageList`；当前最后一条
  assistant 消息的 text block 传 `streaming` 给 `MessageContent`，流式中走纯文本
  (`whitespace-pre-wrap`) 分支跳过 ReactMarkdown+rehypeHighlight，回合结束后自动恢复完整 markdown。
- **R4 拖拽 rAF 节流**：新增 `shared/utils/rafThrottle.ts`（latest-wins、rAF 合帧、cancel），
  `useDragResize` / `TaskConsolePanel`（且同时移除其内联 mousemove 逻辑）/ `SplitLayout` 接入。
- **B2 `transition: all`**：`agent.css` 7 处改为显式属性（background-color/color/border-color/opacity），
  样式测试断言全仓 CSS 无 `transition: all`。
- 余项（B4 滚动条监听合并、B5 2s 日志轮询改长轮询）：影响面独立，结论记录在 prd Notes（B4 保留现状；B5 已因 T6 异步化可控，长轮询需跨栈协议单独立项）。
