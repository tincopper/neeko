# Agent Chat 子 agent 事件能力研究

## 结论

当前三种 Agent Chat 传输都通过后端的 `StreamEvent` 统一出口向前端发送事件，但统一协议目前只表达普通回合、普通工具、工具输出和工具终态，没有“子 agent 开始 / 增量输出 / 完成 / 失败”或父子会话地址字段。

因此本任务 R2 的最小可行实现应分成两层：

1. **立即可做的兼容层**：继续复用 `ToolStart` / `ToolOutput` / `ToolEnd`，把适配器已经能识别的 `task` 工具作为主会话内可展开 TaskCard 展示。OpenCode 已经能提供子 agent 类型和任务标题；已有工具输出也可以显示。
2. **能力受限的诚实降级**：没有可靠子 agent 生命周期事件的传输只能显示已经到达的普通 task 工具输出和终态，不能伪造 `running`、独立子会话或实时进度。若要实现真正的统一子 agent 状态，需先增加有消费者的专门 `StreamEvent` 变体，并分别在各传输中取得可靠的父子关联事实；当前源码没有这样的跨传输事实。

最重要的实现风险是：前端 `useTurnStream` 在收到 `turn_end` 时会把所有仍为 `running` 的工具块强制关闭为 `done`。所以普通 `TaskCard` 的 `running` 只能表示“该工具目前未收到工具终态”，不能直接当作子 agent 已完成或仍在执行的权威状态。后台子 agent 还在跑时，主 agent 可能先结束自己的回合；这一点已经在 Pi hook 体系中被真实事故验证，但该事件链尚未接入 Agent Chat 的 `StreamEvent` 通道。

## 统一协议现状

证据：`src-tauri/src/agent/chat/events.rs` 的 `StreamEvent` 只有：

- `TurnStart` / `TurnEnd`；
- `TextDelta` / `ReasoningDelta`；
- `ToolStart` / `ToolOutput` / `ToolEnd`；
- 审批、用户输入、命令回显、todo、diff、配置、会话结束和错误。

其中工具三件套只带 `session_id`、`call_id`、工具名 / 标题 / 输出 / 状态，没有 `parent_session_id`、子 agent 类型、子任务标题、子 agent 状态或子 agent 原生会话 id。前端镜像 `src/shared/types/agentChat.ts` 与之保持相同形状，也没有子 agent 事件类型。

事件桥 `src-tauri/src/agent/chat/bridge.rs` 的职责是从适配器拉取 `StreamEvent`、分配序号并向 `agent-chat://event` 发出；它不解析传输私有载荷。因此新增子 agent 能力必须在适配器翻译层产出统一事件，并同步 Rust 类型、TS 类型和前端 reducer，不能只在前端根据工具标题猜测。

## OpenCode serve

### 原生事件与当前映射

OpenCode serve 按协议版本分为 V1 / V2，但两者都由 `src-tauri/src/agent/chat/adapter/opencode/pump.rs` 统一挂接事件泵，再分别调用 `events_v1.rs` 或 `events_v2.rs` 翻译；两条路径都产出同一套 `StreamEvent`。

V1 的 `message.part.updated` 里有工具 part，当前映射如下（`events_v1.rs::translate_tool`）：

- `state.status = pending` 或 `running` → `ToolStart`；
- `state.status = completed` → 有完整输出时先 `ToolOutput`，再 `ToolEnd { status: "done" }`；
- `state.status = error` → 有错误文本时先 `ToolOutput`，再 `ToolEnd { status: "failed" }`；
- 同一 `callID` 可能出现 pending + running，翻译器用 `tool_started` 去重。

V1 当前没有把工具执行中的增量结果投影成 `ToolOutput`。完成态快照才携带输出，所以 task 的“实时输出”能力受限于服务端是否在 part 更新里提供可消费的中间状态；当前实现只消费完成 / 错误快照。

V2 的原生事件形状在 `.trellis/tasks/archive/2026-10/10-20-opencode-2x-serve-dual-stack/research/opencode-2x-protocol.md` 的事件表中记录为：

- `session.tool.input.started`：`data.id` + `data.name`；
- `session.tool.called`：`data.id` + `data.input`；
- `session.tool.progress`：工具进度载荷；
- `session.tool.success` / `session.tool.failed`：最终输出和终态。

当前 `src-tauri/src/agent/chat/adapter/opencode/events_v2.rs` 的实际映射是：

- `session.tool.input.started` 只把 `id → name` 放入 `V2State.tool_names`，不发送事件；
- `session.tool.called` → `ToolStart`，工具名来自缓存，标题由共享的 `tool_title` 计算；
- `session.tool.success` / `session.tool.failed` → `ToolOutput`（拼接 `content[].text`）+ `ToolEnd`；
- `session.tool.progress` 当前没有 match 分支，因此被忽略。

这意味着 OpenCode V2 当前虽然原生有 progress 事件，但 Agent Chat 没有消费它；对子 agent 的增量输出不能据此宣称已经可用。要接入，至少需要定义 progress 载荷如何映射到已有 `ToolOutput`，并验证该输出只属于对应 `call_id`、不会把父回合结束误判为子 agent 结束。

### OpenCode task 的子 agent 识别信息

`src-tauri/src/agent/chat/adapter/opencode/tool_title.rs` 是 V1 / V2 共用的标题渲染点。工具名为 `task` 时，它从输入读取：

- `subagent_type`，缺失时回退 `general`；
- `description`，存在时附加任务说明；
- 输出形如 `general Task: 扫描代码库并总结模块边界`。

因此 OpenCode 的 `task` 至少可以在现有普通工具协议中稳定地显示子 agent 类型和任务标题。对应回归测试位于 `src-tauri/src/agent/chat/adapter/opencode/tests.rs::task_tool_title_includes_subagent_and_description`。

这不是独立子 agent 事件：

- `call_id` 是 task 工具调用 id，不是子会话 id；
- `ToolStart` 没有父子关系字段；
- `ToolOutput` / `ToolEnd` 只描述该工具调用的输出和终态；
- OpenCode Chat 适配器源码没有读取子会话 id、`parent_id` 或子 agent 专用 SSE 事件。

会话存储侧确实有 `parent_id`，例如 `src-tauri/src/conversation/adapters/opencode/v2/tests/fixtures.rs` 和 `v2/query.rs` 用它排除 child session；但这属于历史会话列表 / 数据库读取域，当前 serve SSE 的 Chat 事件翻译没有把该字段带出来。不能把“数据库里可识别 child session”当成“实时 Chat 流里已经有子 agent 生命周期”。

### OpenCode 最小实现建议

- 保留 `task` → `ToolStart` 的现有映射和标题规则；前端继续用 `TaskCard` 展示 `running`、`done`、`failed` 和已经收到的输出。
- 若本阶段只要求“主会话内可展开的 task 输出 / 状态卡”，不新增协议字段即可覆盖 OpenCode 已有能力。
- 若要求 V2 的实时增量输出，应先补 `session.tool.progress` → `ToolOutput` 的纯翻译测试；这是已有原生载荷到现有统一事件的直接适配，不等于增加独立子会话模型。
- 不要从 `task` 标题推导独立子会话地址或人为延迟 `TurnEnd`。当前协议没有足够事实支撑这两件事。

## Pi RPC

### Agent Chat RPC 事件当前映射

Pi RPC 的事件翻译在 `src-tauri/src/agent/chat/adapter/pi_rpc/translate.rs`，当前明确消费：

- `message_update` 中的 `assistantMessageEvent.type = text_delta` / `thinking_delta` → `TextDelta` / `ReasoningDelta`；
- `tool_execution_start` → `ToolStart`；
- `tool_execution_update` → `ToolOutput`；
- `tool_execution_end` → `ToolOutput`（最终结果）+ `ToolEnd`；
- `agent_settled` → `TurnEnd`；
- `extension_ui_request` 的 `select` / `confirm` → `RequestApproval`。

`tool_execution_start` 的工具输入是 `toolCallId`、`toolName`、`args`；当前是通用工具映射，没有对 `task`、`subagent` 或子会话字段做专门处理。`assistantMessageEvent` 中的 `toolcall_*` 仍明确标注为一期不映射。

Pi 会话层 `src-tauri/src/agent/chat/adapter/pi_rpc/session.rs` 通过 `agent_settled` 作为唯一稳定回合终点，并把它转成 `TurnEnd`；`agent_end`、压缩和重试相关事件不会结束回合。这一判据对队列和“主回合不能提前完成”很重要，但它只知道 Pi 主 RPC 回合的稳定终点。

### Pi 子 agent 的真实事实在哪里

仓库已有关于 `@tintinweb/pi-subagents` 的一手代码证据，但它位于 hook 模板链，不在 Pi RPC Chat 事件链：

- `src-tauri/src/agent/hooks/templates/neeko-pi-status.ts` 订阅 `pi.events` 的 `subagents:started`、`subagents:completed`、`subagents:failed`；
- 载荷至少有 `id`，开始事件还带 `type`、`description`；
- 模板用 `activeChildren` 集合维护正在运行的后台孩子；
- 主 agent `agent_settled` 时若孩子仍在运行，会把完成信号放入 `heldCompletion`，等孩子清空后再补发；
- 空闲期新出现孩子时补发 `turn_started`，避免主会话已被判定完成后无法回到运行态。

同一事实在 `.trellis/spec/backend/agent-chat-transports.md` 的“后台子 agent：根会话已 settle，孩子还在跑”章节和 `src-tauri/src/agent/hooks/templates/tests.rs::templates_hold_completion_while_background_children_run` 中有明确记录。该链路解决的是 live session / hook 状态，不是 `agent-chat://event`；模板的 `post` 目标是 live session 状态上报，也没有把子 agent 的输出转成 Chat 的 `StreamEvent`。

模板还处理了另一个不同问题：`NEEKO_SESSION_ID` 是 PTY 进程级环境变量，进程内子会话会继承它。`isChildSession` 依据 `sessionManager.getHeader().parentSession`，并在能力存在时用 `getSessionFile()` 为空识别 in-memory 子会话；子会话事件必须整条不上报，否则会污染父会话标题、native session id 和完成状态。这个事实说明仅凭 Neeko session id 无法安全建立 Chat 的父子关系。

### Pi 最小实现建议

- 当前 Agent Chat 可以继续显示 Pi 原生 `tool_execution_*` 已经提供的普通工具输出。
- 不能把 hook 的 `subagents:*` 事件直接当作 Pi RPC 事件使用：它们来自不同通道，payload 和生命周期也不同，且当前 RPC 适配器没有订阅 / 转发路径。
- 若后续要把 Pi 子 agent 接入 Agent Chat，首先要决定单一事实源：让 Pi 扩展通过明确的 RPC / stdout 载荷把子 agent 生命周期和输出送到 Chat，或由后端另建可靠桥接；不能从 hook 的 live session 状态反推 Chat 内容。
- 复用已有 `TurnEnd` 的完成判据时，必须保留“主 agent settle 但后台孩子仍在运行”的 held-completion 语义；否则前端会提前显示主回合完成。该逻辑应在真实 Pi 子 agent 事件进入统一层之后实现，不能先用本地前端状态猜测。

## ACP

### 原生事件与当前映射

ACP 适配器在 `src-tauri/src/agent/chat/adapter/acp.rs` 处理 JSON-RPC `session/update`：

- `agent_thought_chunk` → `ReasoningDelta`；
- `agent_message_chunk` → `TextDelta`；
- `turn_end` / `agent_idle` → `TurnEnd`；
- `tool_call` → `ToolStart`，读取 `toolCallId`、`toolName`、`title`；
- `tool_output` → `ToolOutput`；
- `tool_end` → `ToolEnd`；
- `command_run`、usage、配置更新和审批也有对应映射。

ACP 的 `tool_call` 载荷是协议层通用工具调用形状。当前代码没有读取或保存子 agent 类型、任务标题、父会话 id、子会话 id 或专门的 child lifecycle update。若具体 ACP agent 把子 agent 暴露成名为 `task` 的普通工具，现有映射最多会让它作为普通 `ToolCard`（随后由前端按 `name === 'task'` 进入 `TaskCard`）；这不是 ACP 跨 agent 的保证。

ACP 适配器的能力声明在 `chat_capabilities()` 中明确 `resume: false`；`AgentAdapter::resume` 也没有覆写。ACP 当前不能作为可靠的原生子会话恢复入口。其 `SessionRequest::Turn` 只向同一个 ACP session 发 `session/prompt`，并不提供子 agent 调度 / 子会话路由。

### ACP 最小实现建议

- 只把 ACP 已经发出的 `tool_call` / `tool_output` / `tool_end` 当普通工具事件消费。
- 只有在某个具体 ACP agent 的真实 `session/update` 载荷被确认包含稳定的子 agent 标识和生命周期时，才增加该 agent 的适配器投影；不能因为 ACP 允许扩展 update 名称就声明统一子 agent 能力。
- 当前 ACP 应明确降级为“已有 task 工具输出可见；无可靠实时子 agent 状态时不伪造进度”。

## 前端现状与约束

前端类型和 reducer 证据：

- `src/features/agent-chat/types.ts` 的 `ToolCard` 只有 `callId`、`name`、`title`、`status` 和可选 `output`；没有子 agent 字段。
- `src/features/agent-chat/hooks/useTurnStream.ts` 收到 `tool_start` 后调用 `recordToolStart`，按工具名归一化后追加普通 `tool` block；`tool_output` / `tool_end` 按 `call_id` 更新。
- `src/features/agent-chat/components/WorkRows.tsx` 对 `tool.name === 'task'` 选择 `TaskCard`，因此 OpenCode 的 task 标题和状态已经有现成展示入口。
- `src/features/agent-chat/components/TaskCard.tsx` 默认闭合；有输出时头部按钮可展开，状态图标分别表示 running / failed / done。没有输出时只显示静态头部。
- `src/features/agent-chat/hooks/useTurnStream.ts` 的 `turn_end` 会调用 `closeRunningTools`，将消息中所有 `running` 的普通工具块改成 `done`，随后用话轮账本生成 `worked` block。

这套设计适合“task 工具作为主回合内的一个工具块”，不适合直接承载“主回合已经结束但子 agent 仍在运行”。如果增加专门子 agent 事件，前端必须单独维护子 agent 生命周期，且 `closeRunningTools` 不能把子 agent 状态无条件改为 done；否则 R2 的“主回合不会因子 agent 未结束而提前完成”仍会失败。

## 能力矩阵

| 传输 | 当前可得到的子 agent 相关事实 | 当前可统一成 `StreamEvent` 的内容 | 当前不能诚实统一的内容 | 最小降级 |
| --- | --- | --- | --- | --- |
| OpenCode serve V1 | `task` 工具输入中的 `subagent_type` / `description`；工具调用 id；完成 / 错误输出 | `ToolStart`、完成态 `ToolOutput`、`ToolEnd` | 独立 child session id；V1 实时 task 输出；子 agent 是否仍在主回合结束后运行 | TaskCard 显示标题、已收到输出和工具终态 |
| OpenCode serve V2 | `task` 工具输入中的同样字段；`session.tool.*` 工具生命周期；原生有 `session.tool.progress` | `ToolStart`、成功 / 失败 `ToolOutput`、`ToolEnd`；progress 需补映射后才能用 | 当前实现没有消费 progress；没有 child session 事件 / 父子关系 | TaskCard 显示标题和已有输出；不宣称实时进度 |
| Pi RPC | 普通 `tool_execution_*`；另有 hook 侧 `subagents:*`，但不在 Chat RPC 流 | 普通工具三件套；`agent_settled` → `TurnEnd` | hook 事件不能直接作为 Chat 事件；当前 RPC 没有子 agent 输出 / 地址；后台孩子与主 settle 的关联不在 StreamEvent | 显示已有普通 task/tool 输出；无子 agent 实时状态时不伪造 |
| ACP | 通用 `session/update` 的 `tool_call` / `tool_output` / `tool_end` | 普通工具三件套 | 当前未发现跨 ACP 的子 agent 字段或专门事件；ACP resume 也未实现 | 具体 agent 若发 `task` 可按普通 TaskCard 显示，否则只显示通用工具 |

## 推荐实施顺序

1. **先覆盖现有统一层**：为 OpenCode `task` 的 `ToolStart`、输出和失败终态补齐适配器测试与前端 TaskCard 测试，确保 `running` / `completed` / `failed` 和已有输出可见。
2. **补 OpenCode V2 progress（若 R2 需要增量）**：只把有明确 `id` 的 `session.tool.progress` 翻译成现有 `ToolOutput`，并用事件序列测试验证不串 call id。这个改动有真实生产消费者，不属于无消费者的能力声明。
3. **为真正的子 agent 生命周期单独做协议设计**：至少需要 child id、父 session / turn 关联、类型 / 标题、`running|completed|failed` 和增量输出的可选载荷；前后端同步类型，并在 `useTurnStream` 外或明确的 session-level reducer 中消费。
4. **先接有一手事实的传输**：Pi 需要把 `pi.events` 的子 agent事实以 Chat 可读通道传出，并处理主 settle + 后台 child 的 held completion；OpenCode 需要确认 serve SSE 是否提供稳定 child session / task progress 关联；ACP 需要针对具体 agent 取得真实扩展载荷。未完成这些事实验证前，其他传输保持“已有 task 输出 + 明确终态”的降级。
5. **不要复用历史会话的 `parent_id` 作为实时事件桥**：conversation 域只证明磁盘中有父子 session 层级，不证明当前 serve / RPC / ACP 流能实时送达这些子会话的输出，也不能解决父回合结束时的生命周期竞态。

## 证据索引

- 统一事件类型：`src-tauri/src/agent/chat/events.rs`、`src/shared/types/agentChat.ts`
- 事件桥：`src-tauri/src/agent/chat/bridge.rs`
- OpenCode V1 翻译：`src-tauri/src/agent/chat/adapter/opencode/events_v1.rs`
- OpenCode V2 翻译：`src-tauri/src/agent/chat/adapter/opencode/events_v2.rs`
- OpenCode 事件泵：`src-tauri/src/agent/chat/adapter/opencode/pump.rs`
- OpenCode task 标题：`src-tauri/src/agent/chat/adapter/opencode/tool_title.rs`
- OpenCode task / V2 工具测试：`src-tauri/src/agent/chat/adapter/opencode/tests.rs`
- Pi RPC 翻译：`src-tauri/src/agent/chat/adapter/pi_rpc/translate.rs`
- Pi RPC 请求 / settle / child 无关边界：`src-tauri/src/agent/chat/adapter/pi_rpc/session.rs`
- ACP 翻译：`src-tauri/src/agent/chat/adapter/acp.rs`
- 前端工具类型与消费：`src/features/agent-chat/types.ts`、`src/features/agent-chat/hooks/useTurnStream.ts`、`src/features/agent-chat/components/WorkRows.tsx`、`src/features/agent-chat/components/TaskCard.tsx`
- Pi hook 子 agent 事实与 held completion：`src-tauri/src/agent/hooks/templates/neeko-pi-status.ts`、`src-tauri/src/agent/hooks/templates/tests.rs`
- 传输协议长期证据：`.trellis/spec/backend/agent-chat-transports.md`
- OpenCode V2 原生事件抓包和字段：`.trellis/tasks/archive/2026-10/10-20-opencode-2x-serve-dual-stack/research/opencode-2x-protocol.md`
