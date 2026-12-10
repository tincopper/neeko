# Agent Chat Worked 与子 agent 输出展示

## Goal

让每轮完成后的 Worked 摘要保持紧凑，并让主会话内的 `task` 子 agent 调用在执行时可识别、可展开查看输出、完成后保留明确终态。

## Requirements

- Worked 卡片新增时默认折叠，只显示耗时和工具摘要；点击仍可展开/收起。
- `task` 工具卡片明确表现为子 agent 任务，显示标题、running/done/failed 状态和已收到的 output。
- task 在 running 状态时允许用户直接展开查看已到达输出；完成或失败后不强制打开长内容。
- 复用现有 `ToolStart`/`ToolOutput`/`ToolEnd`；没有稳定 child session id 或跨传输 child lifecycle 时不伪造独立会话和实时进度。
- OpenCode 现有 task 标题（`subagent_type` + `description`）继续作为展示来源；OpenCode V2 `session.tool.progress` 只有在载荷字段有测试证据时才接入，否则维持已有输出降级。

## Acceptance Criteria

- [ ] WorkedCard 初始 `aria-expanded=false`，手动展开/收起测试通过。
- [ ] TaskCard running/done/failed 与 output 展示测试通过；running output 可查看，done 默认折叠。
- [ ] AgentChatTabView 的 task 事件序列只产生一个 task 卡片，输出更新不丢失，turn_end 后终态正确。
- [ ] Rust OpenCode task 标题现有测试继续通过；不新增无消费者的 child event 能力声明。
- [ ] 相关前端窄测通过。

## Out of scope

- 独立子 agent tab、子会话历史恢复、跨 agent 统一 child session 协议。
- 从 Pi hook/live-session 状态反推 Agent Chat 子 agent 输出。
