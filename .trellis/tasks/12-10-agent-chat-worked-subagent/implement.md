# Worked 与子 agent 输出执行计划

1. [x] 在组件测试中先锁定 Worked 默认折叠和 TaskCard running/done 展开判据，确认 Red。
2. [x] 改 `WorkedCard.tsx` 默认状态；改 `TaskCard.tsx` running 初始展开判据。
3. [x] 如测试需要，补充 task 状态/输出的可访问属性和最小 CSS，不引入新协议字段。
4. [x] 运行 `pnpm vitest run src/features/agent-chat/components src/features/agent-chat/hooks/__tests__/useTurnStream.test.ts`。
5. [x] 将结果交给父任务集成；若 OpenCode progress 无可靠字段证据，记录为明确降级而不扩范围。
