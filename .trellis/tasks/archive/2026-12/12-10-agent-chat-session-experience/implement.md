# Agent Chat 会话体验优化执行计划

## 实施顺序

### 批次 1：Worked 与 task 子 agent 展示

- [x] 启动并完成 `12-10-agent-chat-worked-subagent` 任务规划，确认无额外协议需求。
- [x] 先补 Worked 默认折叠的组件测试，再改默认状态。
- [x] 补 TaskCard 运行态输出展示与状态测试；确认完成态仍折叠。
- [x] 运行相关 agent-chat 组件/事件测试。

### 批次 2：Session owner 与恢复修复

- [x] 启动 `12-10-agent-chat-session-restore`。
- [x] 为 `useAgentSessionLifecycle` 增加 generation、外部恢复 prepare/commit/abort 和唯一 bind 入口。
- [x] 修复初始 tab 已有 session 时不应被首次 effect 取消的问题。
- [x] 修改 `useChatRestore` 为两阶段提交：分页历史 + native resume 成功后才 commit；失败保留 target/error 可重试。
- [x] 将恢复事件纳入 `bindSession` 的 pending event drain；旧 workspace/target 结果不可提交。
- [x] 增加 deferred Promise 竞态测试，确认旧 silent session/resume 不覆盖新 session。
- [x] 运行恢复 hook、生命周期 hook、AgentChatTabView 恢复相关测试。

### 批次 3：Multi-turn 能力与 prompt 队列

- [x] 启动 `12-10-agent-chat-prompt-queue`，确认依赖批次 2 的 session owner API 已稳定。
- [x] Rust/TS 增加 `multi_turn` capability，所有现有 request-channel adapter 明确声明；补 roundtrip/投影测试。
- [x] 修改 `agent_stream`：带 `sessionId` 的续写若 manager 不再拥有同 agent/workspace session，返回明确 conflict；首轮无 `sessionId` 仍创建新 session；补 Rust 命令/manager 回归测试。
- [x] 扩展 tab data/editorStore merge 规则以保存 per-tab 队列项；旧数据兼容为空。
- [x] 扩展 `useCommandQueue` 为完整 snapshot/FIFO/failed/paused/cancel 状态机。
- [x] 改 ChatComposer：运行中保留可提交的队列按钮，Stop 仍只停止当前回合；加入队列列表与删除/继续入口。
- [x] 在 useAgentChat 中把即时发送与队列发送收敛到同一个 dispatchTurn；快照 files/skills/model/agent/workspace。
- [x] 在 useTurnStream 的唯一 settlement 入口消费 FIFO，确保 turn_end/session_done/error 不重复消费。
- [x] agent/workspace/session 变化时暂停或失败队列，禁止自动转投新会话；continuation conflict 与普通发送失败进入同一可见失败路径，队列项可操作。
- [x] 运行 queue hook、composer、AgentChatTabView 和 capability 测试。

### 批次 4：跨子任务集成与收尾

- [x] 验证 `AgentChatTabView` 完整序列：运行中输入 → queue panel → turn end → FIFO turn → Worked 折叠。
- [x] 验证 History/ResumeList 恢复期间不能重复点击、成功后 config/session events 到达、失败可 Retry。
- [x] 检查 Rust/TS capability 类型、事件常量、API wrapper 和 workspace identity 没有漂移。
- [x] 按 TDD 规则对新增关键测试做一次 Red 变异验证。
- [x] 只在全部改动收敛后执行一次 `pnpm check:quick`。
- [x] 更新必要 spec，完成 `python3 ./.trellis/scripts/add_session.py`；不要主动提交代码。

## 验证命令

- 前端窄测：`pnpm vitest run src/features/agent-chat`
- Rust 窄测：`cd src-tauri && cargo test agent::chat`（具体名称按实际模块过滤）
- 最终门禁：`pnpm check:quick`

## 风险文件与回滚点

| 风险区域 | 回滚点 |
| --- | --- |
| `useAgentSessionLifecycle` / `useChatRestore` | 可先回滚 generation/restore coordinator，保留 conversation 分页与普通发送 |
| `agentChat.ts` / `events.rs` capability | 若 capability wire 不完整，关闭 queue 入口并保留普通发送；不要保留假队列 |
| `editorStore.ts` / `tab.ts` 队列槽位 | 删除 queue field 与 merge 规则即可回到实例内空队列，但需同步移除 queue UI |
| `useTurnStream` settlement | 恢复 queue 不自动消费，保留手动发送/删除，避免重复 turn |
| OpenCode task UI | 独立回滚 TaskCard 视觉/默认展开策略，不影响普通 ToolCard 协议 |

## 评审检查点

- [x] sessionId 的所有成功绑定都经过 session owner，恢复 hook 不直接写 ref。
- [x] 旧 generation 的异步结果不能覆盖当前 tab/session；创建出的过期后端 session 会被取消。
- [x] 队列项不从当前 composer 或当前 model 重新推导；每条发送一次。
- [x] `multi_turn` 是真实前端消费的能力位；旧后端缺字段按 false。
- [x] Worked 完成态默认闭合；子 agent task 只显示有证据的状态和输出。
- [x] 不新增独立 child session 事件或伪造子 agent progress。
