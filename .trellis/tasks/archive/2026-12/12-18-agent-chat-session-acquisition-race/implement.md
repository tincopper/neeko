# Implement — 会话获取单飞 + 世代 CAS 绑定

## 顺序（TDD：先写失败测试，再实现）

### Step 1 · 新增 `useSessionAcquisition.ts` + 测试

- 新建 `src/features/agent-chat/hooks/useSessionAcquisition.ts`（实现 design §2.1）。
- 新建 `src/features/agent-chat/hooks/__tests__/useSessionAcquisition.test.ts`（heredoc/单测直测）：
  1. `ensureSession` 单飞：两次并发调用只触发一次 `open`，两个 Promise 都得到同一 sid；
  2. 已绑定后 `ensureSession` 直接返回当前 sid（不再 open）；
  3. open resolve 但 token 过期（期间 `discardSession` / `prepareExternalSession`）→
     Promise reject、`cancelAgentStream(sid)` 被调用、`sessionIdRef` 不变；
  4. `prepareExternalSession` → 旧会话被 cancel、ref 清空、token generation 递增（首调为 1）；
  5. 成功 `bindSession` 推进世代：先前 token 失效、新 token 可再次提交；
  6. `discardSession` 使在途 `ensureSession` 失效，迟到结果被 cancel；
  7. `flushPendingEvents` 在成功提交时以 sid 调用一次。
- 运行 `pnpm vitest run src/features/agent-chat/hooks/__tests__/useSessionAcquisition.test.ts` 确认先红后绿。

### Step 2 · `useAgentSessionLifecycle.ts` 接上 acquisition

- `useAgentSessionLifecycle` 内部改用 `useSessionAcquisition`，保持原有对外行为：
  - 首落定 agent 开静默会话、切 agent 先 cancel 旧会话、重挂载保留已有会话；
  - `restoreTargetRef` / `primeAgentBaseline` / `restoreTargetRef` 清除时机不变；
  - 新增导出 `ensureSession: () => Promise<string>`、`currentToken: () => SessionToken`；
  - `bindSession(sid, token)` token 必填；`SessionToken` 从 acquisition 再导出。
- 更新 `useAgentSessionLifecycle.test.ts`：
  - tokenless `bindSession('sid-new')` 改为 `const token = result.current.currentToken(); bindSession('sid-new', token)`；
  - 新增：静默会话在途时调用 `ensureSession()` 复用同一 `agent_chat_open`（`toHaveBeenCalledTimes(1)`）；
  - 新增：先开静默、再 `prepareExternalSession('pi')` + `bindSession('sid-restore', token)` 成功后，
    迟到的静默 sid 被 `cancelAgentStream` 且 `sessionIdRef.current === 'sid-restore'`；
  - 新增：在途静默获取期间 `discardSession()` → 迟到结果被 cancel 且 ref 保持 undefined。
- 运行 lifecycle 单测确认。

### Step 3 · 队列保存点事务化（`queueDispatch.ts` + `useQueueCoordinator.ts`）

- 新建 `src/features/agent-chat/hooks/queueDispatch.ts`，承接 `pump` 的异步发送/失败回滚
  （design §2.3），参数化依赖（`ensureSession`、`currentToken`、`isCurrent`、`discardSession`、
  `fail`、`pauseAll`、`appendSystemMessage`、`setStreaming`、`startAgentChat` 等）。
- `useQueueCoordinator` 参数：移除 `bindSession`，加入 `ensureSession` / `currentToken` /
  `isCurrent`；`pump` 同步门禁 + 乐观状态在 coordinator 内，随后调用 `queueDispatch`。
- 更新 `useQueueCoordinator.test.ts`：
  - `setup()` 提供 `ensureSession: () => Promise.resolve(sessionIdRef.current)`、
    `currentToken: () => ({ generation: 1, agentId: 'opencode' })`、`isCurrent: () => true`；
    移除 `bindSession` mock；
  - 新增：`ensureSession` 挂起期间不调 `startAgentChat`；resolve 后带该 sid 续聊；
  - 新增：`ensureSession` reject → 队列项 `failed`、系统消息、`pauseAll`，无 `startAgentChat`；
  - 新增：`ensureSession` 挂起期间再次 `handleSend` → 入队（第二条不并发发送）；
  - 既有「Conflict 丢弃会话身份」仍通过 catch 路径触发 `discardSession`。
- 运行 coordinator 单测确认。

### Step 4 · `useLiveSessionActivity` 正向恢复 + 绑定守卫

- 改签名 `{ sessionId, sessionIdRef, setStreaming }`（design §2.4）。
- 更新 `useLiveSessionActivity.test.ts`：
  - 删除/改写「ready 清 streaming」用例 → 断言 `ready` / `unverified` 不调用 `setStreaming`；
  - 新增 `failed` / `stopped` → `setStreaming(false)`；
  - 新增 `sessionIdRef.current !== sessionId` 时 snapshot 不写（迟到的旧 sid 快照无效）；
  - 保留 running/awaitingApproval → true、无条目不动、kind 匹配。
- 运行该单测。

### Step 5 · `useAgentChat.ts` 接线 + 事件订阅抽取

- 新建 `src/features/agent-chat/hooks/useAgentEventStream.ts`：承接 `listen(AGENT_CHAT_EVENT)`
  的 effect（数组归一、sid 过滤 / pending buffer、safeUnlisten、disposed 清理）。
- `useAgentChat.ts`：
  - 改用 `useAgentEventStream({ sessionIdRef, applyEvent, bufferPending })`；
  - 解构 `ensureSession`、`currentToken` 并在 `useQueueCoordinator` 传入；
  - `useLiveSessionActivity({ sessionId: data.sessionId, sessionIdRef, setStreaming })`；
  - 确认行数 ≤ 484（ratchet）。
- 既有 `AgentChatTabViewQueue.test` / `AgentChatTabView.test` 中 listen 取 handler 方式不变。

### Step 6 · 视图/接线测试更新与新增回归

- `AgentChatTabView.test.tsx`：
  - 「切换 agent 后发送消息不复用旧 sessionId」：invoke mock 对 `agent_chat_open` 首次/二次返回
    不同 id（'s1' → 's2'），断言切换后 `agent_stream` 的 `sessionId === 's2'` 且不为 's1'；
  - 新增侧边/选区 AI 回归（同一 `AgentChatTabView`，停靠与中央 tab 共用）：
    ① 渲染带 `pendingPrompt: { text, autoSend: true, nonce }`、`agent_chat_open` 延迟兑现的新 chat；
    ② 渲染无 pendingPrompt、静默预开延迟兑现时手动发送（对应右侧栏入口点开后在预开完成前发送）。
    均断言 `agent_chat_open` 调用 1 次、兑现后 `agent_stream` 调用 1 次且 `req.sessionId === <open 返回 sid>`；
    期间不出现 `sessionId === undefined` 的 `agent_stream`；
  - 新增 live 快照 ready 不清 WorkingIndicator 的视图级用例（可选，若 hook 层已钉死可只留 hook 测）。
- `composerWiring.test.ts` 静态护栏按新落点更新：
  - 读取新增 `useSessionAcquisition.ts`/`queueDispatch.ts`/`useAgentEventStream.ts`；
  - 「唯一 drain 实现」断言仍钉 `flushPendingEvents?.(sid)` 与 `flushPendingEvents?.` 调用点；
  - 「发送路径不再自己写 session id」改为断言 coordinator/queueDispatch 使用 `ensureSession` 且
    不带 `sessionId: sessionIdRef.current` 的创建型发送；
  - 静默预开/report 断言跟随 `openAgentChat(` 落点（lifecycle 或 acquisition）。
- `configOptionsWiring.test.ts`：
  - `discardSession` body 断言改读 `useSessionAcquisition.ts`；
  - `invalidationEffect` 断言保持在 lifecycle（`prevAgentRef` + 只依赖 agent）。
- 检查是否有其它测试直接构造 `useQueueCoordinator` / `useLiveSessionActivity` 参数导致类型错误并同步。

### Step 7 · 收尾验证

1. 定向 vitest：
   ```
   pnpm vitest run src/features/agent-chat/hooks/__tests__/useSessionAcquisition.test.ts \
     src/features/agent-chat/hooks/__tests__/useAgentSessionLifecycle.test.ts \
     src/features/agent-chat/hooks/__tests__/useQueueCoordinator.test.ts \
     src/features/agent-chat/hooks/__tests__/useLiveSessionActivity.test.ts \
     src/features/agent-chat/hooks/__tests__/usePendingPromptConsumer.test.ts \
     src/features/agent-chat/hooks/__tests__/useChatRestore.test.ts \
     src/features/agent-chat/components/__tests__/AgentChatTabView.test.tsx \
     src/features/agent-chat/components/__tests__/AgentChatTabViewQueue.test.tsx \
     src/features/agent-chat/components/__tests__/composerWiring.test.ts \
     src/features/agent-chat/hooks/__tests__/configOptionsWiring.test.ts
   ```
2. 收尾只跑一次 `pnpm check:quick`（含全量静态检查与改动相关单测 + 护栏）。
3. 如新增约定（单飞获取 / 世代 CAS / live 正向恢复）需回写
   `.trellis/spec/frontend/state-management.md` 或 hook-guidelines，按 spec 更新规则同步。
4. 不主动提交代码；按流程记录 session。
