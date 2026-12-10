# Prompt 队列与会话恢复生命周期研究

## 结论

当前 Agent Chat 已具备复用原生会话的后端通道，但前端还没有把“回合结束”“队列消费”“会话恢复”和“session 生命周期”收敛成一个状态机。最小可行方案应保留现有 `agent_stream` / `agent_chat_resume` / `SessionRequest::Turn` 协议，只增加一个前端的顺序编排层，并让恢复流程通过同一个 session owner 提交会话身份。

最需要优先修复的竞态有四个：

1. `useCommandQueue` 只是本地 `enqueue` 骨架，未接入发送、回合结束、失败、停止或 tab 生命周期；运行中按 Enter 提交的 prompt 会被 `useAgentChat.handleSend` 静默丢弃。
2. `useAgentSessionLifecycle.openSilentSession`、普通发送和恢复都可以并发产生 session；旧请求较晚返回时会覆盖新 agent 或新恢复会话的 `sessionIdRef`。
3. `useChatRestore` 没有恢复中锁、失败状态或操作代号；重复点击可以启动多次恢复，失败时会清掉自动恢复标记而失去重试入口，历史读取与 resume 也可能属于不同的异步操作。
4. 恢复路径没有调用 `drainPending(sid)`。后端在 `create` / `resume` 阶段就可能发 `session_start`，而前端在 `await resumeAgentChat()` 返回前没有 session id，会把事件放进 pending buffer 后永远不消费。

建议的回滚边界是：先只做“单 tab、单 workspace、单 session 的 FIFO 队列 + 原子恢复”，不做跨 tab / 跨应用持久化、不改变 agent 原生 resume 语义、不新增独立子 agent 会话模型。任何需要后台持久化队列、跨会话调度或 agent orchestration 的改动都应拆出本任务。

## 现有数据流与事实源

### Prompt 发送

```text
RichComposer / Send button
  → submitComposer()
  → ComposerSubmission { promptText, files }
  → useAgentChat.handleSend()
  → startAgentChat(StreamChatRequest)
  → Rust agent_stream
      ├─ manager.owns(sessionId, agentId, workspace)
      │    └─ manager.send(SessionRequest::Turn { prompt, model_id })
      └─ 未命中时新建 adapter session + spawn_session_pipeline
  → AGENT_CHAT_EVENT
  → useTurnStream / useSessionLevelEvents
```

证据：

- [src/features/agent-chat/components/composer/submitComposer.ts](../../../../src/features/agent-chat/components/composer/submitComposer.ts)：`ComposerSubmission` 只包含 prompt 文本和文件投影；Enter 与按钮共用 `submitComposer`。
- [src/features/agent-chat/hooks/useAgentChat.ts](../../../../src/features/agent-chat/hooks/useAgentChat.ts)：`handleSend` 在 `streaming` 时直接 `return`，正常发送时才调用 `toRequestSkills()`、`startAgentChat()` 并把返回的 session id 写回 tab。
- [src-tauri/src/agent/chat/commands.rs](../../../../src-tauri/src/agent/chat/commands.rs)：`agent_stream` 先按 agent + `WorkspaceSession` 检查复用，命中后向 `SessionRequest::Turn` 投递。
- [src-tauri/src/agent/chat/events.rs](../../../../src-tauri/src/agent/chat/events.rs)：`SessionRequest::Turn` 已是统一多轮请求，携带 `prompt` 和可选 `model_id`。

### 会话身份

会话地址不是单独的 project id，而是 `WorkspaceSession { projectId, worktreePath }`。后端 `SessionHandle` 同时保存 agent 和 workspace，`AgentChatManager::owns()` 只有三者都匹配才允许续写。这是队列必须复用的边界：不能在前端只保存 session id，然后跨 agent 或 workspace 继续发送。

证据：

- [src/features/agent-chat/api/agentChatApi.ts](../../../../src/features/agent-chat/api/agentChatApi.ts)：`StreamChatRequest.workspace` 必填，`sessionId` 只是可选续写目标。
- [src-tauri/src/agent/chat/manager.rs](../../../../src-tauri/src/agent/chat/manager.rs)：`SessionHandle.workspace`、`owns()`、`send()`、`register()`、`unregister()`。
- [src-tauri/src/agent/chat/commands.rs](../../../../src-tauri/src/agent/chat/commands.rs)：`resolve_workspace_ctx()` 统一解析 cwd，`build_resume_cursor()` 保存 workspace 与 cwd。

### 恢复

```text
History / 空 Chat ResumeList
  → ConversationMeta { id, agentId, nativeSessionId, model, workspace-scoped list }
  → useChatRestore
      1. 更新 tab agent / local model
      2. getConversationMessages(meta.id)（内部逐页 IPC）
      3. resumeAgentChat(req, nativeSessionId)
      4. sessionIdRef + editorStore tab data
  → 后续 handleSend 带 sessionId
  → agent_stream → SessionRequest::Turn
```

证据：

- [src/features/agent-chat/hooks/useChatRestore.ts](../../../../src/features/agent-chat/hooks/useChatRestore.ts)：恢复列表按 `{ kind: 'unit', workspace }` 查询，恢复时先读历史，再调用 `resumeAgentChat`。
- [src/features/conversation/api/conversationApi.ts](../../../../src/features/conversation/api/conversationApi.ts)：`getConversationMessages()` 通过 `getConversationMessagesPage()` 逐页组装，符合单次 IPC 载荷边界。
- [src/features/agent-chat/api/openChatTab.ts](../../../../src/features/agent-chat/api/openChatTab.ts)：History 入口把 conversation id 与 native session id 成对写入同一 tab。
- [src/app/dock/wrappers/ConversationsPanelWrapper.tsx](../../../../src/app/dock/wrappers/ConversationsPanelWrapper.tsx)：History 点击入口使用当前 `activeWorkspaceSession` 打开 Agent Chat tab。
- [src-tauri/src/agent/chat/commands.rs](../../../../src-tauri/src/agent/chat/commands.rs)：`agent_chat_resume` 用原生 session id 创建新的 Neeko live session，之后普通 `agent_stream` 才能通过 Neeko session id 续写。

## 已确认的竞态与状态丢失点

### Q1. 运行中按 Enter 会丢 prompt

[useCommandQueue.ts](../../../../src/features/agent-chat/hooks/useCommandQueue.ts) 当前只有：

- `QueuedMessage { id, text, status: 'queued' }`；
- `enqueue(text)`；
- hook 实例内的 `useState`。

它没有消费、删除、失败或重试动作，也没有在 [useAgentChat.ts](../../../../src/features/agent-chat/hooks/useAgentChat.ts)、[ChatComposer.tsx](../../../../src/features/agent-chat/components/ChatComposer.tsx) 或回合事件中被调用。

`ChatComposer` 在 `streaming` 时禁用按钮并显示 Stop，但 [RichComposer.tsx](../../../../src/features/agent-chat/components/composer/RichComposer.tsx) 的 Enter 仍然调用 `submitComposer`。`submitComposer` 会先调用 `onSend`，随后无条件清空编辑器；`handleSend` 发现 `streaming` 后直接返回，所以 Enter 发送的文本和文件投影会被清掉，用户没有错误提示。

这也是队列项不能只保存纯文本的直接证据：`ComposerSubmission.files` 来自文档投影，skills 来自 `toRequestSkills()`，model 来自 `selectedModel`，它们都必须在“排队时”快照，而不能等回合结束时从当前 composer 或当前选择器读取。

### Q2. 队列状态随 tab 卸载丢失

`AgentChatTabView` 只在激活 tab 时挂载，切 tab 会卸载它。若直接把现有 `useCommandQueue` 接进 `useAgentChat`，队列会随 hook 实例销毁而消失。现有 [messageCache.ts](../../../../src/features/agent-chat/components/messageCache.ts) 只缓存消息，而且明确是进程内 `Map`，不能承担队列身份或持久化。

最小设计应把“待发送项”放到 tab 所属的内存事实源中：优先扩展 `AgentChatTabData`，或建立按 tab id 管理并由 tab cleanup 删除的 feature store。这样切 tab/remount 不会静默丢队列；应用重启时队列可按明确的失败/取消策略清理，因为本任务不引入队列数据库。

不要把队列放模块级 Map 而不随 tab close 清理，也不要将“后端是否已接收”做成前端长期镜像。队列只表示用户尚未完成的 UI 投递意图；真正的 session 存活仍通过后端读/写接口确认。

### Q3. 当前回合没有唯一的“可消费边界”

`streaming` 在多个位置被关闭：

- `useTurnStream` 的 `turn_end`；
- `useTurnStream` 的 `session_done`；
- `useSessionLevelEvents` 的 `error`；
- `useAgentChat.handleCancelTurn`；
- `useAgentChat.handleStop`；
- 发送失败 catch。

现在没有任何一个位置触发队列消费。未来如果分别在这些位置调用 `sendNext`，会出现同一队列项被发送两次，尤其是 `turn_end` 后紧接 `session_done` 或 `error` 的传输。

最小设计应建立一个单一的 `TurnSettlement` 入口，按 `(session id, turn id, operation generation)` 去重：

- `completed`：允许尝试 FIFO 下一项；
- `error`：保留剩余项但暂停自动消费，并给出可见错误；
- `stopped` / 用户 Stop：不清空队列，保留为 queued/paused，提供明确的继续或删除动作；
- session disconnect / agent switch：所有未发送项转为 failed/blocked，不能自动投递给新 agent。

“只停止当前回合”的要求意味着 Stop 不应调用清空队列；是否自动继续下一项必须由这个单一策略决定，不能由 `setStreaming(false)` 的副作用隐式决定。推荐 MVP 采用 Stop 后暂停队列，用户显式继续，避免用户按 Stop 后仍自动执行后续 prompt。

### Q4. `startAgentChat` 的续写失败会静默新建会话

后端 [commands.rs](../../../../src-tauri/src/agent/chat/commands.rs) 的 `agent_stream` 只在 `manager.owns(sid, agent, workspace)` 为真时走 `SessionRequest::Turn`。如果 session 不存在、已被取消、agent/workspace 不匹配，它会记录 warning，然后创建一个新的 session 并返回新的 id。

这对普通发送是合理的降级，但对队列是危险的：队列以为自己在当前原生会话中续写，后端却可能静默开了新会话。最小安全边界有两种实现方式：

1. 让前端在发送前知道“当前 transport 支持 live multi-turn”，并在 session 不可复用时将队列项标记失败；或
2. 增加一个明确的后端结果/能力契约，区分 `continued` 与 `created`，队列只允许 `continued` 结果自动消费。

不能把 `Capabilities.resume` 当成这个能力：它表示原生历史 resume，不等于当前 live session 是否有 `request_channel` 和 `SessionRequest::Turn`。

若采用新的 `multi_turn` 能力字段，必须同时有真实前端消费者（队列入口门控）和所有 adapter 的实现/测试，不能只声明而不消费。后端已有 `AgentAdapter::chat_capabilities()` 值对象与 `Capabilities` 投影，是最合适的单一声明链。

### Q5. session manager 不负责回合串行化

[AgentChatManager::send](../../../../src-tauri/src/agent/chat/manager.rs) 只是查找 `SessionHandle` 并向 `mpsc::Sender<SessionRequest>` 发送请求；manager 没有 in-flight turn 锁或队列。各 adapter 虽然都有 `request_channel()` / `SessionRequest::Turn` 的实现，但前端必须保证同一 session 一次只投递一个 turn。

因此队列不能用“连续调用 `startAgentChat` 的 Promise 顺序”代替回合顺序。`startAgentChat` 返回只代表请求路径接受/创建，不代表上一 turn 已完成。FIFO 的消费点必须绑定统一事件流里的 turn settlement。

相关实现证据：

- [src-tauri/src/agent/chat/adapter/acp.rs](../../../../src-tauri/src/agent/chat/adapter/acp.rs)：ACP 的 `Turn` 会在 prompt 前处理模型切换。
- [src-tauri/src/agent/chat/adapter/opencode/request.rs](../../../../src-tauri/src/agent/chat/adapter/opencode/request.rs)：serve transport 的 `Turn` 走 per-turn model。
- [src-tauri/src/agent/chat/adapter/pi_rpc/session.rs](../../../../src-tauri/src/agent/chat/adapter/pi_rpc/session.rs)：Pi RPC 的 `Turn` 先尝试切模型，再发送 prompt。
- [src-tauri/src/agent/chat/adapter.rs](../../../../src-tauri/src/agent/chat/adapter.rs)：adapter 的 `request_channel()` 是 live page-to-agent 请求通道。

### Q6. Stop/cancel 会让前端继续持有失效 session id

`handleStop` / `handleCancelTurn` 会调用 `cancelAgentStream`。后端 `agent_stream_cancel` 发送 `SessionRequest::Cancel` 后立即 `manager.unregister(&session_id)`。前端没有在 Stop 后清除 `sessionIdRef` 或建立“当前 session 已不可续写”的状态。

下一条 prompt 仍可能带旧 `sessionId`；后端 `owns()` 失败后会新建 session。队列若不识别这个边界，会把后续 prompt 误投到新会话，并且用户看不到“会话已改变”的原因。

最小方案：取消后由 session owner 产生一次 `session invalidated` 结算；队列保持 visible，但全部项暂停/失败，直到显式新建或恢复 session。不要让后续 FIFO 消费自动依赖一个可能已被 manager 注销的旧 id。

### Q7. `openSilentSession` 有迟到覆盖竞态

[useAgentSessionLifecycle.ts](../../../../src/features/agent-chat/hooks/useAgentSessionLifecycle.ts) 的 `openSilentSession()` 在 agent 首次落定或切换时异步调用 `openAgentChat()`，返回后直接写：

- `sessionIdRef.current = sid`；
- `editorStore.updateTab(..., { sessionId: sid })`。

没有 operation generation 或当前 agent/workspace 检查。下面的序列会产生错误：

```text
旧 agent A 的 openAgentChat 开始但未返回
→ 用户切换到 agent B
→ discard A，开始 B 的 openAgentChat
→ B 先返回并绑定 B-session
→ A 迟到返回并覆盖 sessionIdRef / tab data
```

已有生命周期测试只覆盖“先 cancel 再 open”和“首次 agent 会 open”，没有延迟返回的反例。该竞态也是恢复流程的根因之一：恢复切 agent 时 lifecycle 可能先开一个静默 session，之后 `agent_chat_resume` 又开原生恢复 session，两个异步结果可以互相覆盖。

最小修复不是增加更多 `primeAgentBaseline` 调用，而是让 session owner 为每个启动/恢复操作分配 generation；只有仍是当前 generation、agent、workspace 和 tab 的结果可以 commit。过期的已启动 session 必须立即 cancel/close，不能只丢掉前端 id。

### Q8. 恢复流程没有真正抑制 lifecycle 的自动开会话

`useChatRestore.restoreConversation()` 在切换 agent 后调用 `primeAgentBaseline(targetAgentId)`。这个调用只能让 agent effect 不把 session id 清掉，但不能阻止 `useAgentSessionLifecycle` 在 agent 变化时执行 `openSilentSession()`。

因此从 agent A 恢复 agent B 时，实际可能是：

```text
updateTab(agent=B)
→ lifecycle discard A + openSilent B-silent
→ restoreAgentChat(native-id) + open B-resumed
→ 两个 session 先后返回，谁最后写入谁覆盖 tab
```

如果恢复同一 agent，当前的静默 session 也没有被 `discardSession()` 释放，恢复成功后旧静默 session 可能继续留在后端 manager 中。

建议把“选择 agent 后的静默打开”和“外部恢复”放在同一个 session owner 的替换操作里：恢复开始时先暂停自动 open、取消旧 live session；历史与原生 resume 成功后一次性 adopt 新 sid；失败则释放新旧半初始化资源并保留可重试目标。

### Q9. 恢复期间重复点击、重复启动和失败清理不完整

`ResumeList` 的恢复按钮只调用 `onRestore(meta)`，没有 `disabled` 或恢复中状态。`restoreConversation` 没有 `restoring` 锁，所以双击可以并发执行多次 `getConversationMessages` 和 `resumeAgentChat`。

自动恢复路径的 `doneRef` 只防同一个 hook 实例重复 effect，但不是异步操作代号。`finally` 无条件清除 `resumeConversationId` / `resumeNativeSessionId`：

- resume 失败时，用户只得到系统消息，tab 上已没有可重试目标；
- 旧恢复操作迟到时，可能清除用户后来写入的新恢复目标；
- `messageCount > 0` 在 effect 入口短路时不会清除标记，若该 tab 之后仍保留缓存，会持续跳过恢复。

最小设计：

- 恢复 target 固定为 `{conversationId, nativeSessionId, agentId, workspaceKey}`；
- 每次 restore 分配 `restoreGeneration`，重复点击复用/拒绝当前操作；
- 只有成功完成“历史 + resume + session bind”后才清除 tab 上的 target；
- 失败保留 target 与 error，提供 Retry；
- 任何 commit 前检查 generation、tab id、workspace key 和 target 仍相同。

### Q10. 历史读取与 resume 的错误被拆开处理

当前历史读取失败会被吞掉：

```ts
try {
  const history = await getConversationMessages(meta.id);
  setMessages(() => convertHistory(history));
} catch {
  // 续写仍继续，仅丢只读回放
}
```

这会让 UI 显示空消息或旧缓存，但原生 resume 已成功，用户无法判断“历史缺失”还是“新会话”。R4 要求历史、agent、model、workspace 和 native session 属于同一地址；MVP 应把历史失败视为恢复失败，保留 target 供重试，避免建立一个用户误以为完整的半恢复状态。

`getConversationMessages` 本身已经沿用分页 IPC，故不需要在本任务重新设计载荷通道。需要关注的是异步取消：tab 被关闭或 workspace 变化后，迟到的历史结果不能再写入当前 tab；若 resume 已启动但操作变旧，应取消返回的 Neeko session。

### Q11. 恢复事件可能永久停在 pending buffer

[usePendingEventDrain.ts](../../../../src/features/agent-chat/hooks/usePendingEventDrain.ts) 明确记录：后端 `create()` 可能在 `await openAgentChat()` 返回前发出 `session_start`，事件会在 `sessionIdRef` 为空时暂存，成功拿到 sid 后必须调用 `drain(sid)`。

普通发送和静默打开都在 [useAgentChat.ts](../../../../src/features/agent-chat/hooks/useAgentChat.ts) / lifecycle 中调用 `drainPending(sid)`。但 [useChatRestore.ts](../../../../src/features/agent-chat/hooks/useChatRestore.ts) 只写 `sessionIdRef` 和 tab data，没有拿到或调用 drain。

后果是恢复成功后：

- `session_start` 的 config options 可能不进入 `useSessionConfigOptions`；
- 模型 / mode / thought level 仍显示 loading 或旧会话状态；
- 事件虽然有 seq，但不会再次被 replay。

这是恢复链路的确定性缺口，建议让 session owner 提供唯一的 `bindSession(sid)`，内部同时完成 `sessionIdRef`、tab data 写回和 pending event drain，禁止恢复 hook 自己直接写 ref。

### Q12. 空列表加载失败没有错误态，旧请求也可能覆盖新 workspace

`loadResumableList()` 失败时只写空数组并结束 loading；UI 只能显示“暂无可恢复会话”，无法区分没有历史、能力不支持、IPC 失败或 workspace 错误。

它还按当前 hook 的 `wsProjectId` / `wsWorktreePath` 发请求，但没有取消或 generation 检查。切换 workspace 后旧请求迟到，可能把旧 workspace 的列表写进新 tab；`supportsChatResume()` 的并发结果也没有和请求 generation 绑定。

最小修复：列表请求带 generation，commit 前检查 workspace key；增加 `error` 状态和 Retry。能力查询仍复用现有 [chatResumeSupport.ts](../../../../src/features/agent-chat/utils/chatResumeSupport.ts)，不在前端另建 agent 白名单。

### Q13. app restart 的恢复依赖原生扫描，editorStore 本身不持久化

[messageCache.ts](../../../../src/features/agent-chat/components/messageCache.ts) 明确是进程内缓存。`editorStore.ts` 是普通 Zustand store，没有 tab/session 的持久化 middleware；现有 session 持久化 API 保存的是项目/连接等应用 session，不是编辑器 tab 的完整 Agent Chat 消息。

所以应用重启后的正确链路必须是：

```text
进程内消息缓存不存在
→ History/空 Chat 入口按 Workspace 列出原生 conversation
→ 分页读取历史
→ agent_chat_resume(nativeSessionId)
→ 后续 agent_stream(sessionId) 续写
```

后端 conversation 文档还明确说明 `list_conversations` 只读扫描缓存，不负责每次 list 时 scan。若当前单元从未被 scan 覆盖，列表为空不是前端 cache bug，而是发现前提未满足。此项应作为验收环境前置条件或单独补“扫描入口”任务，不要在队列恢复修复中隐式引入全量扫描。

## 最小设计建议

### 1. 一个 per-tab `TurnCoordinator`

不建议把消费逻辑继续散在 `useAgentChat`、`useTurnStream`、`ChatComposer` 三处。可以先做一个很小的 feature hook/纯 reducer，职责只有：

- 保存当前 tab 的 queued items；
- 接收 composer submission，决定 `sendNow` 或 `enqueue`；
- 接收统一 turn settlement；
- 调用一个 session owner 的 `sendTurn(snapshot)`；
- 对发送结果做一次性 commit / failure。

队列项至少保存：

```ts
interface QueuedTurn {
  id: string;
  promptText: string;
  files: string[];
  skills: string[];
  agentId: string;
  modelId?: string;
  workspaceKey: string;
  status: 'queued' | 'sending' | 'failed' | 'paused';
  error?: string;
}
```

`workspaceKey` 用现有 `WorkspaceSession.key` 产生，不由消费侧拼接。`files` 是 composer 文档投影，`skills` 和 `modelId` 在入队时捕获。队列项应写入 tab 所属的内存状态，保证切 tab/remount 可见；应用重启时不假装恢复未发送的 prompt，统一标记为“应用关闭前未发送”或丢弃前给出明确 UX。

### 2. Session owner 只保留一个 bind/replace 入口

当前 `useAgentChat`、`useAgentSessionLifecycle`、`useChatRestore` 都直接写 `sessionIdRef` / `editorStore.updateTab`，这是恢复竞态的结构性来源。

MVP 可先在 lifecycle 返回三个稳定动作：

- `sendTurn(snapshot)`：校验当前 agent/workspace/session，发送普通或排队 turn；
- `replaceWithResume(target)`：取消旧 session，暂停 silent open，执行原生 resume，成功后绑定；
- `bindSession(sid)`：一次性写 ref、tab data、pending event drain。

所有异步动作使用 generation。旧动作成功返回时，若 generation/agent/workspace/tab 已变，立即取消它创建的后端 session，不得写当前 tab。

### 3. 恢复采用两阶段提交

```text
idle
  → restoring(target, generation)
  → load paged history
  → resume native session
  → bindSession(sid) + commit converted history
  → ready

任一步失败
  → failed(target, error)
  → 保留 target，可 Retry / Cancel
```

恢复过程中：

- ResumeList 按钮 disabled，显示 loading；
- 不允许 composer 发送普通 turn；可以选择禁用输入，避免消息与恢复历史交错；
- 不清除 tab 上的 target；
- 历史与 resume 任何一个失败都不显示为成功恢复；
- 成功后才清除 target，并把 `sessionId` 写入 tab；
- resume 期间的事件由 `bindSession` 统一 drain。

### 4. 先能力门控，再允许排队

队列入口不能根据 `sessionId` 是否存在判断支持情况，也不能复用 native resume 能力。需要一条真实能力来源：

- 适配器声明 live multi-turn；
- `Capabilities` 在 `session_start` 下发；
- 前端只有在能力已知且为 true 时允许运行中 enqueue。

能力未知时显示“会话尚未准备好”，能力为 false 时禁用排队并给出明确提示。这样不会产生“本地队列看起来成功、但 backend 每项都新建会话”的影子队列。

如果不想在本批次增加协议字段，回滚方案是先不开放运行中排队，只修复 Enter 丢失为“输入区 disabled/保留草稿并提示”；不能实现一个没有后端能力确认的假队列。

## 可测试的最小行为矩阵

### 队列

1. 运行中提交非空 composer：立即出现 queue item，保留 prompt/files/skills/model/workspace 快照。
2. `turn_end(completed)`：只发送 FIFO 第一项一次；重复 `turn_end` / `session_done` 不重复发送。
3. 第一项发送失败：状态为 failed，剩余项仍可见；不能静默丢失，也不能自动无限重试。
4. Stop：当前 turn 被取消；队列不被清空；按选定策略暂停并可继续/删除。
5. error / disconnect：队列项转 paused/failed，有可见原因；不向新 session 自动投递。
6. agent switch / workspace switch：旧队列不自动转给新 agent/workspace；每项可取消或显式重新排队。
7. 不支持 live multi-turn：enqueue 入口禁用并显示原因；不发任何本地影子队列。
8. 切 tab/remount：队列仍可见；关闭 tab 清理队列；不要求应用重启后继续发送。
9. 竞态：旧 `startAgentChat` 延迟返回时，不能覆盖新 agent/new resume 的 tab session。

测试应使用 deferred Promise 控制交错，并在迟到链完成后显式 flush microtasks；只 await 主 Promise 会产生假绿。对应参考：[frontend-testing.md](../../../../.trellis/spec/unit-test/frontend-testing.md) 的竞态测试约定。

### 恢复

1. 空 Chat 按 Workspace 地址列出历史；请求只传 `{ kind: 'unit', workspace }`。
2. 成功恢复：历史转换、target agent/model、workspace、native session id 全部属于同一 `ConversationMeta`；返回 sid 后下一次 `agent_stream` 带相同 sid 和 workspace。
3. 恢复期间重复点击只产生一次历史读取和一次 `agent_chat_resume`。
4. 历史读取失败：显示错误，resume 不启动，target 保留可重试。
5. resume 失败：显示错误，清理半初始化 session/旧 silent session，target 保留可重试。
6. 恢复前后 agent effect 不得取消恢复中的 session，也不得另起静默 session 覆盖它。
7. 恢复前收到 `session_start`：成功 bind 后 pending event 被 drain，模型/config 不停留在 loading。
8. 旧 workspace/旧 target 的迟到历史或 resume 结果不能覆盖当前 tab。
9. 无内存 message cache：依然通过 conversation 分页历史 + native resume 成功；不依赖 `messageCache`。
10. app restart 发现前提明确：测试 mock 已扫描的 conversation；扫描未覆盖时显示可理解的空/不可用状态，而不是伪造恢复成功。

后端已有的 `AgentChatManager::owns`、各 adapter 的 `SessionRequest::Turn` 测试可以继续作为协议层回归；本任务只需补前端 coordinator/lifecycle 的交错测试，以及必要的 capability wire round-trip 测试。

## 回滚边界

可以安全回滚的最小切片：

1. 只回滚队列 UI 与 coordinator，保留现有普通单条发送和现有 History resume。
2. 只回滚新的恢复锁/generation，保留既有 `getConversationMessages` 分页接口。
3. 若 live multi-turn capability 无法在本批次完整接通，回滚为运行中禁用提交/保留草稿，不保留本地假队列。
4. 若恢复 atomic commit 引入 UI 复杂度，保留“恢复中遮罩 + 失败可重试 + session owner bind”三条硬约束，历史展示可先在 resume 成功后一次性出现。

不应纳入本批次：

- 跨 tab 或跨 workspace 的共享队列；
- 应用重启后自动重放未发送 prompt；
- 新的持久化数据库或 agent orchestration；
- 独立子 agent session 查看器；
- 修改各 agent 原生 resume 参数或会话存储格式。

## 证据文件索引

| 主题 | 证据 |
| --- | --- |
| 队列未接线 | [useCommandQueue.ts](../../../../src/features/agent-chat/hooks/useCommandQueue.ts)、[useCommandQueue.test.ts](../../../../src/features/agent-chat/hooks/__tests__/useCommandQueue.test.ts) |
| 运行中丢 Enter | [RichComposer.tsx](../../../../src/features/agent-chat/components/composer/RichComposer.tsx)、[submitComposer.ts](../../../../src/features/agent-chat/components/composer/submitComposer.ts)、[useAgentChat.ts](../../../../src/features/agent-chat/hooks/useAgentChat.ts) |
| 回合终态分散 | [useTurnStream.ts](../../../../src/features/agent-chat/hooks/useTurnStream.ts)、[useSessionLevelEvents.ts](../../../../src/features/agent-chat/hooks/useSessionLevelEvents.ts)、[agentChatApi.ts](../../../../src/features/agent-chat/api/agentChatApi.ts) |
| 生命周期覆盖竞态 | [useAgentSessionLifecycle.ts](../../../../src/features/agent-chat/hooks/useAgentSessionLifecycle.ts)、[useAgentSessionLifecycle.test.ts](../../../../src/features/agent-chat/hooks/__tests__/useAgentSessionLifecycle.test.ts) |
| 恢复流程与一次性标记 | [useChatRestore.ts](../../../../src/features/agent-chat/hooks/useChatRestore.ts)、[useChatRestore.test.ts](../../../../src/features/agent-chat/hooks/__tests__/useChatRestore.test.ts)、[openChatTab.ts](../../../../src/features/agent-chat/api/openChatTab.ts) |
| pending event drain | [usePendingEventDrain.ts](../../../../src/features/agent-chat/hooks/usePendingEventDrain.ts)、[useAgentChat.ts](../../../../src/features/agent-chat/hooks/useAgentChat.ts) |
| tab 数据 merge/清除语义 | [editorStore.ts](../../../../src/shared/store/editorStore.ts)、[tab.ts](../../../../src/shared/types/tab.ts) |
| 进程内消息缓存 | [messageCache.ts](../../../../src/features/agent-chat/components/messageCache.ts)、[useMessagesCacheSync.ts](../../../../src/features/agent-chat/hooks/useMessagesCacheSync.ts) |
| conversation 分页与 Workspace scope | [conversationApi.ts](../../../../src/features/conversation/api/conversationApi.ts)、[conversation-adapter.md](../../../../.trellis/spec/backend/conversation-adapter.md) |
| live session 复用与 cwd 绑定 | [manager.rs](../../../../src-tauri/src/agent/chat/manager.rs)、[commands.rs](../../../../src-tauri/src/agent/chat/commands.rs) |
| 多轮请求与能力协议 | [events.rs](../../../../src-tauri/src/agent/chat/events.rs)、[adapter.rs](../../../../src-tauri/src/agent/chat/adapter.rs)、[capabilities.rs](../../../../src-tauri/src/agent/chat/capabilities.rs) |
| transport 的 Turn 实现 | [acp.rs](../../../../src-tauri/src/agent/chat/adapter/acp.rs)、[opencode/request.rs](../../../../src-tauri/src/agent/chat/adapter/opencode/request.rs)、[pi_rpc/session.rs](../../../../src-tauri/src/agent/chat/adapter/pi_rpc/session.rs) |
| 恢复游标持久化 | [session_store.rs](../../../../src-tauri/src/agent/chat/session_store.rs) |
