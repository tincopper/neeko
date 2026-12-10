# Prompt 队列设计

## Queue state

扩展 `useCommandQueue` 为 per-tab FIFO reducer，队列项使用父任务约定的 `AgentChatQueuedPrompt` 快照。队列通过 `AgentChatTabData.queuedPrompts` 留在 tab data 中，保证切 tab/remount 不丢；editorStore 只负责字段合并，不调度。

状态动作：`enqueue(snapshot)`、`beginNext()`、`complete(id)`、`fail(id,error)`、`pause(reason)`、`resume()`、`remove(id)`。`sending` 项只能由当前 coordinator 持有，失败时变 failed，不能被重复 begin。

## Dispatch coordinator

`useAgentChat` 收敛即时发送和队列发送：

- `submissionSnapshot` 在入口捕获 files/skills/model/agent/workspace。
- streaming=false 且无暂停队列时直接 dispatch；streaming=true 或暂停队列存在时 enqueue。
- dispatch 统一追加 user message、设置 streaming、调用 `startAgentChat`，成功后使用 session owner 当前绑定的 session；失败回写 failed queue/system message。
- `useTurnStream` 只通过一个 `onTurnSettled(reason, token)` 回调通知 coordinator；completed 才 beginNext，其他原因暂停。
- 发送成功但 session generation 变化时，session owner 拒绝提交并把项标 failed，不能创建新会话替代旧会话。
- 后端 `agent_stream` 继续路径若 `manager.owns` 失败，返回 `AppError::Conflict`；这保证队列不会把 session 丢失误判成新会话创建成功。无 `sessionId` 的首轮请求仍走创建路径。

## UI

`ChatComposer` 在 streaming 时同时提供 Stop 与 Queue/Send 按钮；RichComposer Enter 继续走同一 `onSend`，因此运行中按 Enter 会入队而不是丢失。`PromptQueue` 放在 composer 上方，显示序号、摘要、状态、删除和继续操作。

## Capability

Rust `ChatCapabilities.multi_turn` 映射到 `SessionStart.capabilities.multi_turn`。前端只在 true 时启用自动队列；unknown/false 使用 fail-closed UI。当前四个 request-channel adapter 声明 true，并用 Rust capability 投影测试钉住。

## Error semantics

- `completed`：自动发送下一项；若 continuation 返回 conflict，则当前项 failed、队列 paused，保留用户操作。

- `stopped`：队列保留 paused，用户显式继续。
- `error`/disconnect：队列项 failed 或 paused，错误可见。
- agent/workspace 变化：旧项标 paused/failed，不能被新上下文消费。

## Tests

纯 queue reducer、deferred session dispatch、TurnEnd 去重、能力门控、组件队列操作、完整 AgentChatTabView FIFO 事件序列。
