# Agent Chat 会话体验优化技术设计

## 1. 交付边界与子任务

父任务只维护跨子任务契约与最终集成验收，实际实现拆为三个可独立验证的子任务：

| 子任务 | 交付 | 依赖 |
| --- | --- | --- |
| `12-10-agent-chat-worked-subagent` | Worked 默认折叠；主会话内 task 子 agent 卡片的状态/输出展示 | 无，可先实现 |
| `12-10-agent-chat-session-restore` | session owner、恢复 generation、pending event drain、恢复失败可重试 | 依赖现有 agent-chat 流；队列接入前完成 |
| `12-10-agent-chat-prompt-queue` | 运行中 prompt 快照、FIFO 消费、队列 UI/取消/失败和多轮能力门控 | 依赖 restore 的 session owner；worked 子任务可并行但最终一起集成 |

本批次不建立独立子 agent session、跨 tab 队列或新的 agent 原生存储格式。

## 2. 模块边界

### 前端

- `src/features/agent-chat/components/`：Worked/task/queue 展示，只消费 feature hook 的数据与动作。
- `src/features/agent-chat/hooks/useAgentChat.ts`：组合消息流、session owner、queue coordinator；不在组件中实现业务状态机。
- `src/features/agent-chat/hooks/useAgentSessionLifecycle.ts`：唯一的 Neeko session 身份绑定点，负责 generation、取消旧 session、绑定新 session、drain pending events。
- `src/features/agent-chat/hooks/useChatRestore.ts`：只负责 conversation 历史读取与原生 resume 编排，通过 session owner 提交结果；不直接写 `sessionIdRef`。
- `src/features/agent-chat/hooks/useCommandQueue.ts`：纯前端 per-tab FIFO 状态与操作，队列项保存完整 `ComposerSubmission` 快照。
- `src/features/agent-chat/api/agentChatApi.ts`：保持薄 IPC wrapper；不把队列或恢复策略放入 API 文件。
- `src/shared/types/agentChat.ts`：Rust `Capabilities` 的 TS 镜像，增加真实消费者使用的 `multi_turn` 能力位。
- `src/shared/types/tab.ts`：`AgentChatTabData` 增加可序列化的队列项槽位与恢复所需的 model 目标；旧 tab 缺字段时按空队列处理。
- `src/shared/store/editorStore.ts`：仅登记新 tab 字段的 merge/clear 规则，不承担队列调度。

### 后端

- `src-tauri/src/agent/chat/capabilities.rs`：增加 `multi_turn` 静态能力声明。
- `src-tauri/src/agent/chat/events.rs`：向前端投影 `multi_turn`；缺失字段仍由前端按 false 兼容。
- 各现有 adapter 的 `chat_capabilities()` 明确声明是否提供 request channel；当前 ACP、OpenCode serve、Pi RPC、DeepSeek harness 都有多轮请求通道，声明为 true。
- 不新增子 agent 事件：当前统一协议没有可靠的 child session/lifecycle 字段，task 子 agent 沿用 `ToolStart`/`ToolOutput`/`ToolEnd`。

## 3. 跨子任务契约

### 3.1 Session owner

`useAgentSessionLifecycle` 对外提供稳定动作：

- `prepareExternalSession(agentId)`：递增 generation，取消当前 live session，阻止本次恢复触发 silent open，返回带 agent/workspace 的 operation token。
- `openSilentSession()`：捕获 generation；返回后只有 token 仍然有效才可绑定，过期结果立即取消后端 session。
- `bindSession(sessionId, token?)`：唯一写入 `sessionIdRef`、tab data `sessionId` 并调用 `flushPendingEvents(sessionId)` 的入口。
- `abortExternalSession(token)`：只取消 token 仍拥有的半初始化 session，不误伤更新后的 session。

所有异步 session 结果提交前都检查：tab 身份、workspace key、agent id、generation。旧结果不得覆盖新 agent、新恢复或新 session。

### 3.2 Queue item

队列项保存发送时的完整快照：

```ts
interface AgentChatQueuedPrompt {
  id: string;
  text: string;
  files: string[];
  skills: string[];
  agentId: string;
  modelId?: string;
  workspaceKey: string;
  status: 'queued' | 'sending' | 'failed' | 'paused';
  error?: string;
}
```

`files` 来自 composer 文档投影，`skills`/`modelId` 在入队瞬间读取，`workspaceKey` 只由传入的 `WorkspaceSession.key` 产生。消费侧不从当前 composer 或当前模型选择器重新推导旧队列项。

### 3.3 Multi-turn capability

Rust `ChatCapabilities.multi_turn` → Rust `StreamEvent::SessionStart.capabilities.multi_turn` → TS `Capabilities.multi_turn` → queue UI/consumer。

- `true`：运行中的 prompt 可以排队，并在 settled turn 后发送；队列续写要求 session owner 提供有效 live session。
- `false` 或能力未知：不创建“看似成功”的本地自动队列；输入区显示清晰的不可排队状态/保留草稿策略。
- 旧后端缺少字段时 TS 按 false 处理，确保向后兼容且 fail-closed。

### 3.4 Turn settlement

队列只由统一回合收尾入口驱动，不在多个 `setStreaming(false)` 分支各自消费：

- `completed`：完成当前 sending 项，按 FIFO 尝试下一项。
- `error`：当前项标记 failed，剩余项保留并暂停，显示错误。
- `stopped`：保留剩余项并暂停，用户可继续或删除；Stop 不自动执行后续 prompt。
- session disconnect / agent/workspace 变化：队列项暂停/失败，不转投新 session。后端 `agent_stream` 收到失效 `sessionId` 时返回 continuation conflict，不得静默创建新 session；只有没有 `sessionId` 的首轮请求才创建新 session。

`turn_end` 以 `(session_id, seq)` 去重；`session_done` 不重复触发同一轮消费。

## 4. 消息与 UI 数据流

```text
RichComposer submit
  ├─ streaming=false + queue empty → dispatchTurn(snapshot)
  └─ streaming=true / queue paused → enqueue(snapshot)

StreamEvent session_start
  → capabilities.multi_turn
  → session owner / config state

StreamEvent turn_start / tool_* / text_*
  → useTurnStream

StreamEvent turn_end
  → close tools + WorkedCard(collapsed)
  → TurnCoordinator.settle
  → FIFO dequeue + dispatchTurn(next snapshot)

History / ResumeList
  → restore generation
  → paged history read
  → native resume
  → session owner.bindSession + drain pending events
  → atomically commit converted history + clear restore target
```

队列项目在真正发送前只出现在 queue panel；发送成功后立即作为普通 user message 加入消息流，避免同一 prompt 同时显示成两条用户消息。发送失败保留 failed queue item 与错误操作，不静默丢失。

## 5. 会话恢复两阶段提交

1. **Prepare**：锁定 restore operation；禁用重复恢复和普通发送；调用 `prepareExternalSession`；保留 tab 上的 target。
2. **Read**：按现有分页 API 读取历史，旧 workspace/target 结果不可提交。
3. **Resume**：用同一个 target 的 agent、workspace、native session id 调 `agent_chat_resume`。
4. **Commit**：`bindSession` 成功后再一次性写入转换后的历史、model、tab session id，并清除恢复 target。
5. **Fail**：任一步失败都取消当前 generation 的半初始化 session，保留 target 与 error，允许 Retry；不把不完整历史当作成功恢复。

恢复 target 只在成功 commit 后清除。自动恢复不再用 `messageCount > 0` 作为唯一短路条件；只要仍有未消费 target，就必须按 generation 处理，防止旧内存 cache 把恢复挡掉。

## 6. 子 agent 处理策略

当前统一协议没有 `child_session_id`、父子 turn 关联或统一 child lifecycle。因而：

- OpenCode `task` 工具继续使用共享标题规则展示 `subagent_type` 与 description；`TaskCard` 显示 running/done/failed 和已收到 output。
- `agent_stream` 的续写分支把“session 不存在或 agent/workspace 不匹配”作为 `AppError::Conflict` 返回；前端将队列项标记失败并暂停，不能把它当作新会话成功。
- running task 默认允许用户直接展开查看实时到达的 output；完成后的 task 保持折叠，避免长输出撑开消息流。
- 不根据 `task` 标题猜原生 session id，不人为延迟 `turn_end`，不把 Pi hook 的 `subagents:*` 状态反推成 Chat 事件。
- OpenCode V2 `session.tool.progress` 的原始载荷当前没有稳定字段契约；若研究/测试不能确认 `id` 与文本输出，留在现有 task output 降级，不增加无证据映射。

## 7. 兼容性、风险与回滚

- 旧 `AgentChatTabData` 没有 queue/restore model 字段：默认空队列、无额外恢复模型。
- 旧 `SessionStart.capabilities` 没有 `multi_turn`：前端禁用自动排队，普通单条发送不受影响。
- session generation 失败时优先释放后端 session，再清理前端身份，避免孤儿进程。
- 队列不跨应用重启自动重放；editorStore 本身不持久化，重启后用户通过 History 恢复原生会话。
- 子任务可分别回滚：Worked/task 只改渲染；Restore 可在不启用 queue 的情况下独立上线；Queue 若 capability/生命周期不完整则整体关闭运行中排队入口，保留普通发送和恢复。

## 8. 验证策略

- 纯 reducer / queue 状态机：FIFO、去重、失败、暂停、取消、workspace/agent 不匹配。
- Hook 竞态：deferred `openAgentChat`/`resumeAgentChat`，验证旧 generation 不覆盖新 session。
- 组件：Worked 默认折叠、TaskCard running output、queue panel/发送/删除/失败态、恢复 loading/error/retry。
- 协议：Rust/TS capability roundtrip 与各 adapter `multi_turn` 声明。
- 集成：`AgentChatTabView` 事件序列 `turn_start → task/tool → turn_end → queued turn`，恢复 `session_start` pending → bind → drain。
- 收尾执行 `pnpm check:quick`；若改 Rust，push/CI 额外覆盖 `cargo test`。
