# Prompt 队列执行计划

1. [x] 等 session-restore 子任务提供 session owner API；先补 `useCommandQueue` reducer 测试并确认 Red。
2. [x] 增加 `AgentChatQueuedPrompt` 类型、tab data 字段与 editorStore merge/clear 规则。
3. [x] 扩展 queue hook：快照、FIFO、sending/failed/paused、删除/继续，并接 tab data 写回。
4. [x] 增加 Rust/TS `multi_turn` capability、adapter 声明和 roundtrip 测试，并修改 `agent_stream` 失效 continuation 返回 conflict（首轮无 session 仍创建）。
5. [x] 改 `useAgentChat` 统一 dispatch 与 settlement；接 session generation 和 workspace/agent 校验。
6. [x] 改 ChatComposer/AgentChatTabView/新增 PromptQueue UI；运行中保留可提交按钮。
7. [x] 补 deferred Promise 与事件序列测试，确认每项只发送一次、停止/失败/continuation conflict 不丢。
8. [x] 运行 agent-chat 窄测、Rust agent chat tests，再交父任务集成。
