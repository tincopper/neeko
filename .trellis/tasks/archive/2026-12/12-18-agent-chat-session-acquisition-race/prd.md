# 修复 Agent Chat 静默预开与首条发送竞态导致的双会话 / Tab 绑定漂移

## Goal

修复「编辑器选区 AI / new-chat 触发 Agent Chat 后，后台在跑但界面不显示运行与回复」的缺陷。
根因是同一 tab 的会话身份有两个互不可见的异步创建者，且绑定为后写者胜。修复后：
同一 tab 的会话获取收敛为单一单飞入口，绑定是带世代的 CAS 提交，运行时状态只认唯一已绑定会话。

## Background（已证实的事实）

- 使用流程澄清：右侧栏的 Agent Chat 入口在**侧边**（右槽 dock tab host）打开，不是在中央 tab 区；
  只有 New action → New Agent chat 显式落组才进中央 tab 区（`usePaneActions` 传 `targetGroup`）。
  选区 AI 的「新建 Chat」（`dispatchSelectionAi case 'new-chat'`）调 `openAgentChatTab` 时**不传
  `targetGroup`**，走 `docksNewTabs` 策略同样落到右侧栏槽；「已打开的 Chat」则经 `deliverChatPrompt`
  向已有 tab 写 `pendingPrompt`。两条路径与右侧栏入口挂载的都是同一个 `AgentChatTabView`，竞态在
  hook 会话获取层，与 surface（侧边/中央）无关。
- 真机日志（2026-12-18 22:12:49）：`agent_chat_open`（.002）与 `agent_stream session_id=None`（.006）
  并发发出。`~/.neeko/agent_sessions.db` 留下两条同前缀会话：
  - `ac_ac69776c_18f25e8edf804670`（空会话，0 轮，无用户输入，`Running`）
  - `ac_ac69776c_18f25e8edfc48ee8`（真实会话，标题「分析一下Leetcode 107题…」，1 轮，`Ready`）
- 同一形态在 10:01、08:51、02:04 的选区 AI 对话中重复出现（每次成对：空会话 + 真实会话）。
- 前端 `useAgentSessionLifecycle` 的静默开会话与 `useQueueCoordinator.pump` 的
  `startAgentChat` 各自写 `sessionIdRef`；真实会话先返回（.722）、静默会话后返回（.743），
  静默会话覆盖绑定。
- 后果链：
  1) 真实会话的流式事件按 `session_id` 过滤，与当前绑定 sid 不匹配 → 界面无回复；
  2) `useLiveSessionActivity` 读到绑定会话的 live 快照 `unverified`/`ready` → `setStreaming(false)`
     → WorkingIndicator 消失；
  3) 队列 coordinator 的 `busyRef` 仍为 true（真实会话从未结算）→ 后续消息入队且永不再发。

## Requirements

### R1 · 单一会话获取入口（single-flight ensureSession）

同一 tab 在任意时刻最多只有一次「获取后端会话」的创建请求：
- 挂载时的静默预开是预取，不是第二个创建者；
- 首次发送（含 `pendingPrompt` 自动发送）在 sid 未落定时必须等待同一个在途获取；
- 获取成功后发送走**续聊**请求（带 `sessionId`），不得再以 `sessionId=None` 另开一条会话。

### R2 · 绑定是带世代的 CAS 提交

- 任何异步结果只能凭发起时取得的 `SessionToken` 提交；世代或目标 agent 不匹配时拒绝提交，
  且必须取消刚创建的后端会话（不泄漏进程）。
- 成功的提交推进世代，使所有在途旧 token 失效。
- `discardSession`（Stop / 切 agent / Conflict 清理）也必须使在途获取失效。
- 生产路径不再存在 tokenless 覆盖写。

### R3 · 运行时状态只认唯一已绑定会话

- `useLiveSessionActivity` 只允许对「当前绑定 sid」的 live 快照生效，且快照只允许声明
  「在跑」（`running` / `awaitingApproval`）与终止态（`failed` / `stopped`）；
  空闲/未知态不得把本地刚置起的 streaming 清掉。
- 队列发送在等待会话获取/发送请求期间仍保持单飞占用（busy），结算/失效路径保持既有语义。

### R4 · 失败可见且不静默漂移

- 等待会话获取失败（IPC 错误或会话身份被替换）时，队列项标 `failed`、剩余项 `paused`、
  追加用户可见系统消息，与既有 `startAgentChat` 失败路径同形。
- 静默预开（非发送触发的预取）失败仍只记日志，不打断用户。

### R5 · 不变的行为与守卫

- `agent_chat_resume` 两阶段提交（prepare → bind → 成功再提交历史）语义不变。
- 切 agent 必须先 cancel 旧会话再为新 agent 开静默会话；重挂载保留已有会话。
- 既有静态接线护栏（composerWiring / configOptionsWiring）按新落点更新，不得删弱。
- 单测：纯函数/关键 hook 路径覆盖；`pnpm check:quick` 通过。

### R6 · 非目标

- 不改后端协议 / 事件名 / 命令清单。
- 不清理历史已产生的空会话（`agent_sessions.db` 旧行）。
- 不重构与本次竞态无关的 agent-chat 流程。

## Acceptance Criteria

1. Agent Chat（侧边 dock 或中央 tab）挂载后，在静默预开尚未返回时立即自动发送 `pendingPrompt`
   或手动发送：`agent_chat_open` 仅调用一次，`agent_stream` 等待并携带该 `sessionId`，后端只产生一条会话。
2. 在途静默获取晚于另一条提交返回时：其结果被拒并调用 `agent_stream_cancel`，
   当前绑定保持另一条会话。
3. `Stop` / 切 agent / 恢复接管发生在静默获取在途时：迟到结果被拒且被取消。
4. 绑定会话处于 streaming 时，live 快照的 `ready` / `unverified` 不再清空 WorkingIndicator；
   快照 `running` 可恢复指示，`failed` / `stopped` 会清空。
5. 队列在「等待会话获取」期间收到第二条发送时保持入队，首条结算后自动续发；
   获取失败时按 R4 结算。
6. 相关单测（lifecycle / queue coordinator / live activity / 视图接线）全绿，
   `pnpm check:quick` 全绿。
