# 优化 Agent Chat 会话体验

## Goal

让 Agent Chat 在长时间运行、多轮输入、子 agent 协作和应用重启/切 tab 后仍然可预测：用户能快速查看结果摘要，知道子 agent 是否仍在执行，可以连续输入并按顺序处理，也能可靠恢复原生会话及历史消息。

## Background and confirmed facts

- Agent Chat 的工具事件统一由 `StreamEvent` 传递；前端 `useTurnStream` 在 `turn_end` 生成 `worked` block。
- `src/features/agent-chat/components/WorkedCard.tsx` 当前 `useState(true)`，所以每轮完成后默认展开。
- `src/features/agent-chat/hooks/useCommandQueue.ts` 已有 FIFO `enqueue`，但没有消费、删除、失败状态，也未接入 `useAgentChat`、`ChatComposer` 或回合结束事件。
- 后端已有可复用的多轮通道：`agent_stream` 在 session 归属匹配时发送 `SessionRequest::Turn`；ACP、OpenCode serve、Pi RPC 等适配器都有请求通道。队列不需要另造 agent 协议，前端应在当前回合结束后逐条投递。
- `task` 工具已由 OpenCode 适配器统一生成为 `ToolCard`，当前 `TaskCard` 只展示任务标题、状态和已经收到的输出，输出默认折叠；前端没有独立的子 agent 会话模型或查看入口。
- Agent Chat 消息在组件挂载时从 `messageCache` 恢复，但该缓存是按 `tabId` 的进程内 `Map`，应用刷新/重启后丢失。原生历史恢复另走 conversation 域分页读取，并通过 `resumeConversationId` / `resumeNativeSessionId` 一次性启动。
- `useChatRestore` 当前先切换 tab 的 agent 和模型，再异步读取历史，随后调用 `agent_chat_resume`；自动恢复以 `messageCount > 0` 作为短路条件，并在流程结束时清除恢复标记。
- `useAgentSessionLifecycle` 会观察 agent 变化并清理/重建 session；恢复流程需要与该生命周期协调，否则可能把恢复中的 session 当作 agent 切换而取消，或在 tab 重挂载时失去 session 身份。
- 现有 conversation 域支持按 Workspace 单元列出会话、分页读取正文、按原生 session id 恢复；后端 `ServeAdapter` 和 `PiRpcAdapter` 已实现 chat resume，能力入口由后端能力查询门控。
- Agent Chat 使用固定事件常量 `agent-chat://event`，消息 reducer 已能按 `seq` 接收事件批次；新增状态应复用现有事件和请求通道，避免另建重复的跨端协议。

## Requirements

### R1. Completed worked result is collapsed by default

- 每个回合完成后新增的 Worked 卡片默认折叠，只显示耗时和工具摘要。
- 用户点击卡片头部后可以展开/收起；失败工具仍保留可发现的状态和人工展开路径。
- 该默认行为在实时消息和历史恢复渲染中一致，不影响用户已经手动展开的其他卡片。

### R2. View sub-agent execution

- 当 agent 派生子 agent 时，主会话中必须显示可识别的子 agent 条目，至少包含子 agent 类型/标题和 `running`、`completed`、`failed` 状态。
- 子 agent 运行期间，用户可以展开该条目查看已经到达的输出；后续输出应持续更新，不必等主回合结束。
- 子 agent 条目不能被误算成主 agent 的普通命令/文件工具，也不能导致主回合提前显示完成。
- 需要优先复用现有统一事件和适配器能力；不同 agent 无法提供实时子 agent 事件时，应显示已有的 task 输出和明确的终态，不伪造不存在的实时进度。

### R3. Queue prompts while a turn is running

- 用户在当前回合运行时提交新的非空 prompt 时，prompt 按提交顺序进入当前 Agent Chat tab 的队列，并立即在消息区或队列区域可见。
- 当前回合结束后自动按 FIFO 顺序发送下一条；每条队列消息只发送一次，并复用当前 session 的多轮 `Turn` 通道。
- 队列中的 prompt 要保留必要的 composer 请求数据（文本、文件投影、skill/模型等本轮参数），不能只保存纯文本后丢失用户选择的上下文。
- 队列发送、当前回合失败、用户停止、session 断开或 agent 切换时要有确定行为：队列不能静默丢失；用户能删除/取消排队项，必要时能看到失败提示。
- 输入区在运行中仍可提交/排队，停止按钮继续只负责停止当前回合；新 prompt 不得直接并发写入同一个 agent session。
- 队列功能对不支持多轮请求通道的 agent 要有明确降级（禁用排队或提示无法排队），不得创建一个看似成功但不会执行的本地影子队列；带有失效 `sessionId` 的续写请求必须返回可见失败，不能静默新建会话后继续消费队列。

### R4. Reliable session restoration

- 从 History 或空 Chat 的“恢复上次对话”入口恢复时，历史消息、agent、模型、workspace 和原生 session 必须属于同一条会话地址。
- 恢复期间不能被 agent 生命周期 effect 取消或被旧 tab/session 覆盖；恢复成功后新 prompt 应继续写入原生会话，而不是新建会话。
- 恢复失败时保留可理解的错误状态，并清理半初始化 session/恢复标记；重试或重新进入 tab 不应重复追加历史或重复启动恢复。
- 切换 tab 后回来、关闭并重新打开应用后，若已有可恢复的原生会话，应能重新获得历史并继续对话；仅依赖进程内消息缓存不算恢复成功。
- 恢复历史应沿用现有分页 IPC，不能把无界会话一次性通过单个 JSON Command 返回。

### R5. Additional code-backed UX improvements

- 只纳入与上述链路直接相关、能通过测试验证的改进，例如队列可见性/取消、恢复中的 loading 与重复提交保护、子 agent 状态可访问性和消息列表性能。
- 不扩展为全新的 agent orchestration、跨会话队列、完整子 agent 独立编辑器或新的持久化数据库，除非实现 R2/R3/R4 必须。

## Acceptance Criteria

- [ ] Worked 卡片完成后默认闭合；组件测试覆盖默认状态与手动展开/收起。
- [ ] 子 agent 条目在运行、增量输出、完成和失败状态下可见；没有可用实时子 agent 事件时不伪造进度；主回合不会因子 agent 未结束而提前完成。
- [ ] 运行中的连续新 prompt 按 FIFO 排队，回合结束后逐条发送；队列项可见且可取消；当前回合停止、发送失败、agent 切换和 session 断开都有测试覆盖；失效 session 不会被后端静默替换成新会话。
- [ ] 恢复入口能在已有历史/无内存缓存/切 tab 重挂载场景下正确读取历史、绑定同一个 native session，并成功发送后续 prompt；恢复竞态和失败清理有回归测试。
- [ ] 前后端协议、类型、事件来源和适配器能力声明保持一致；不新增无消费者的能力声明或事件。
- [ ] 相关 Vitest/Rust 单测通过，且收尾执行 `pnpm check:quick` 通过。

## Product decision

- 子 agent 的“查看”先实现为主会话内可展开的实时输出/状态卡：显示子 agent 类型、任务标题、运行状态和持续追加的输出。底层 agent 没有可靠实时子会话地址时，不伪造独立子会话入口；如后续能统一提供原生子会话地址，再单独扩展独立查看与恢复。

## Out of scope

- 不改变各 agent 原生会话存储格式或 CLI 的 resume 参数语义。
- 不把所有 terminal/History 会话统一迁移到 Agent Chat。
- 不在单次 IPC 返回无界完整会话或子 agent 大文本。
