# Agent Chat 会话恢复执行计划

1. [x] lifecycle 先写 deferred 测试：旧 `openAgentChat` 迟到不得覆盖新 session 且被 cancel；`prepareExternalSession` 取消旧 session；`bindSession` 触发 pending drain；首次挂载已有 session 不 discard/open。
2. [x] 实现 generation/token、`prepareExternalSession` / `bindSession` / `abortExternalSession` / `isCurrent`；所有绑定收敛到 `bindSession`。
3. [x] 删除 `useAgentChat` 卸载时 cancel 会话的 effect；关 tab 仍由 `agentChatTabCleanup` 取消。
4. [x] 重挂载时从 live-sessions 快照读取该 chat session 状态，running/awaitingApproval → `setStreaming(true)`。
5. [x] 为 `useChatRestore` 增加 `restoring`/`restoreError`/token 单飞与两阶段提交测试（先 Red）。
6. [x] 改 `useChatRestore`：owner 注入、分页历史 + resume 成功后原子 commit、失败保留 target/error、成功才清 target、`doneRef` 只自动跑一次。
7. [x] UI：`ResumeList` 支持 restoring 禁用态；`AgentChatTabView` restoring 时显示 RestoreBanner 替代 composer，错误时显示 Retry。
8. [x] 补 AgentChatTabView 重挂载/恢复事件序列测试，跑窄测：
   - `pnpm vitest run src/features/agent-chat/hooks`
   - `pnpm vitest run src/features/agent-chat/components`
9. [x] 不跑 `pnpm check:quick`（父任务收尾统一跑），不提交代码；汇报改动与测试结果。
