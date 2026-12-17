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

- [ ] `live-dot-running` 不再触发 Paint/Style 每帧（Timeline 复测或 CSS 断言）
- [ ] GPU 默认策略有实现或结论记录
- [ ] 流式 markdown 有节流单测/基准
- [ ] 其余小项处理或记录结论
- [ ] `pnpm check:quick` 通过
