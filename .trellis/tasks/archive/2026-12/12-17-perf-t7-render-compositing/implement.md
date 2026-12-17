# T7 Implement

1. 样式：`animations.css` live-dot 改 transform/opacity 伪元素环；`agent.css` 7 处 transition:all 改精确属性；
   新增 `src/styles/__tests__/renderPerformance.test.ts` 断言两条契约。
2. GPU 默认：`appConfigNormalize.ts` 默认 true；`strategies/index.ts` `?? true`；跑 settings/terminal 测试。
3. 流式 markdown：`MessageContent` 增 streaming 轻量分支 + 测试；`MessageList` / `AgentChatTabView` 透传。
4. 拖拽 rAF：新增 `rafThrottle.ts` + 单测；接入 `useDragResize`（更新其测试用 rAF 冲刷）、
   `TaskConsolePanel`、`SplitLayout`。
5. 验证：`pnpm check:quick` + agent-chat / shared / styles 测试。
