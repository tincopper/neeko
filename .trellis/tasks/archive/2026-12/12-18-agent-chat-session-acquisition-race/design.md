# Design — 会话获取单飞 + 世代 CAS 绑定

## 1. 第一性原理

被破坏的不变量：

1. **单一创建者 / 单实例**：一个 tab 同一时刻只应对应一条后端会话。现状有两个互不可见的
   异步创建者（静默预开、发送时创建型 `agent_stream`），两次并发 = 两条后端会话。
2. **绑定是提交（commit）而非赋值**：现状 `sessionIdRef.current = sid`（后写者胜）。
   任何在途异步链都能覆盖当前身份。
3. **运行时状态从唯一已绑定会话派生**：`streaming`、事件过滤、live 快照、队列 busy 各自
   读一个可变 sid 局部变量，sid 漂移后三者互相矛盾（真实会话在跑、UI 空闲、队列永挂）。

对应设计原则：

- 会话获取是**单飞资源获取（single-flight）**：预取与首次使用共享同一个 Promise；
- 绑定是**带世代的 CAS 提交**：token 不匹配则拒绝并回收后端资源；
- 发送是事务：`ensureSession() → startAgentChat({ sessionId })`，不在未知身份上发起创建型发送；
- 运行时状态只接受已绑定会话的事实，live 快照只做正向「在跑」恢复，不做反向清除。

## 2. 模块边界

### 2.1 新增 `hooks/useSessionAcquisition.ts`（会话身份唯一所有者）

把 `useAgentSessionLifecycle` 里世代 / token / 绑定 / 单飞逻辑抽出，避免超过 300 行
（`useAgentSessionLifecycle` 当前 295 行）并让「身份写入只在一个文件」：

```ts
export interface SessionToken { generation: number; agentId: string }

export interface SessionAcquisition {
  sessionIdRef: React.MutableRefObject<string | undefined>;
  /** 当前世代 + 当前 agent 的 token（发送路径在 ensureSession 之后捕获） */
  currentToken: () => SessionToken;
  isCurrent: (token: SessionToken) => boolean;
  /** 同步 agent 基线（agent 落定 / 外部接管目标） */
  setAgent: (agentId: string | undefined) => void;
  /**
   * 单飞获取：已绑定返回当前 sid；在途返回同一个 Promise；否则用 open 创建并提交。
   * 提交被拒（token 过期）时抛 StaleSessionError（后端 sid 已被 cancel）。
   */
  ensureSession: (open: (token: SessionToken) => Promise<string>) => Promise<string>;
  /** 唯一身份写入点；token 过期时拒绝并 cancel(sid)。成功提交推进世代。 */
  bindSession: (sid: string, token: SessionToken) => boolean;
  /** 彻底作废：推进世代 + 清 ref/tab + cancel 当前会话（在途结果随之失效） */
  discardSession: () => void;
  /** 外部接管（恢复）：换代 + 收掉旧会话 + 设 agent 基线，返回本次 token */
  prepareExternalSession: (agentId: string) => SessionToken;
  /** 放弃本次外部接管；token 仍是当前世代时作废当前会话 */
  abortExternalSession: (token: SessionToken) => void;
}
```

内部状态（全部 ref，不触发渲染）：
- `sessionIdRef`
- `generationRef`（单调递增；每次提交 / 失效都推进）
- `agentRef`（当前目标 agent）
- `inflightRef: { token; promise } | null`（单飞槽）

语义细节：

- `ensureSession(open)`：
  - `sessionIdRef.current` 存在 → `Promise.resolve(sid)`；
  - `inflightRef` 且 `token.generation === generationRef.current` → 返回同一 promise；
  - 否则取 `token = { generation, agentId: agentRef.current }` 发起 `open(token)`；
  - resolve 后调用 `bindSession(sid, token)`；被拒则抛 `StaleSessionError`，promise；任何结果都清掉对应 in-flight 槽（按 promise 身份比较，避免清掉新一次获取）。
- `bindSession(sid, token)`：
  - 校验 `isCurrent(token) && token.agentId === agentRef.current`；
  - 失败：`cancelAgentStream(sid)`，返回 false；
  - 成功：`generation += 1`（使所有旧 token 失效）、清 in-flight、写 `sessionIdRef`、`updateTab({ sessionId: sid })`、`flushPendingEvents?.(sid)`。
- `discardSession()`：`generation += 1`、清 in-flight、取旧 sid 清 ref/tab 并 `cancelAgentStream(old)`。
- `prepareExternalSession(agentId)`：`generation += 1`、清旧会话（cancel）、`agentRef = agentId`，返回 `{ generation, agentId }`。不额外再 bump（初始调用得到 generation=1，兼容既有测试语义）。
- `abortExternalSession(token)`：token 仍当前时执行作废（discard 语义）。
- `cancelAgentStream` 失败静默（与既有实现一致）。

### 2.2 `useAgentSessionLifecycle.ts` 变薄为「生命周期编排」

职责只剩 agent 变化 effect、恢复目标抑制、静默预开包装：
- 持有 `prevAgentRef`、`restoreTargetRef`、`primeAgentBaseline`；
- 组合 `useSessionAcquisition`，注入 `flushPendingEvents`；
- `openSilentSession` 改为调用 `acquisition.ensureSession(token => openAgentChat({
  agentId, workspace, prompt: '', mode: 'auto', modelId
}))`（保留 catch 记 warn 的静默失败语义）；
- agent 落定 / 切换 effect：`setAgent(key)`、首落定且已有 session 时保留、否则 `discardSession()` + `onAgentChanged?.()` + `void openSilentSession()`；
- `prepareExternalSession` = `primeAgentBaseline(target)` + `restoreTargetRef = target` + `acquisition.prepareExternalSession(target)`；
- `bindSession` 包装：通过后清 `restoreTargetRef`；
- `abortExternalSession` 包装：清 `restoreTargetRef`（仅当前 token）；
- 对外保留 `SessionToken` 类型 re-export；额外返回 `ensureSession: () => Promise<string>`（暴露给 coordinator）。

### 2.3 `useQueueCoordinator.ts` 发送路径事务化

接口变化（替换 `bindSession` 依赖）：
```ts
ensureSession: () => Promise<string>;
currentToken: () => SessionToken;
isCurrent: (token: SessionToken) => boolean;
```
`pump`（保持同步入口 + 内部 async，抽取为 `queueDispatch.ts` 以守住 300 行）：
1. 原有门禁（busy/streaming/restoring/队列空/paused/agent/workspace 匹配）；
2. 同步：`busyRef = true`、`streamingRef = true`、追加乐观用户消息、清草稿、`setStreaming(true)`、`resetTurn()`；
3. `await ensureSession()` → 得 `sid`，并捕获 `token = currentToken()`；
4. `await startAgentChat({ ..., sessionId: sid })`；
5. 成功后校验 `isCurrent(token)` 与绑定 sid 仍为 `sid`（不一致视为失效：不自动绑定、不发后续；收掉多余返回 sid（若不同于 sid）防止泄漏）；
6. 失败：
   - `StaleSessionError` / `!isCurrent(token)`：`busyRef=false, streamingRef=false, setStreaming(false)`，`fail(item, '会话身份已被替换，本条未提交')`、`pauseAll()`、追加 `⚠ 启动会话失败: 会话身份已被替换`；
   - 普通错误：同上 + `message.includes('Conflict')` 时 `discardSession()`、`fail(item, message)`、`⚠ 启动会话失败: ${message}`；
7. 成功期间 `busyRef` 保持到 `onTurnSettled`（既有结算语义不变）。
不再调用 `bindSession`。

### 2.4 `useLiveSessionActivity.ts` 只正向恢复 + 绑定守卫

新签名：
```ts
useLiveSessionActivity({ sessionId, sessionIdRef, setStreaming })
```
- selector 不变（`kind==='chat' && sessionId` 的 `state` 原始值）；
- effect 仅在 `sessionId && state && sessionIdRef.current === sessionId` 时动作：
  - `running` / `awaitingApproval` → `setStreaming(true)`；
  - `failed` / `stopped` → `setStreaming(false)`；
  - `ready` / `unverified` → no-op（不得清掉本地刚置起的 streaming）。
- 回合正常结束由 `turn_end` / `session_done` / `error` 结算；Stop 由 `handleStop` 清。
- 更新文件头 docstring 说明「正向恢复」理由（原「ready 也清」会与乐观置位竞态）。

### 2.5 `useAgentChat.ts` 接线

- 解构新增 `ensureSession`、`currentToken`；传给 `useQueueCoordinator`；
- `useLiveSessionActivity` 传入 `sessionIdRef`；
- 为守住 484 行 ratchet 基线：把事件订阅 effect（`listen` + safeUnlisten 清理，约 40 行）
  抽到新文件 `hooks/useAgentEventStream.ts`（同样单一 listen 点），`useAgentChat` 调用它。
  行为零漂移，`AgentChatTabViewQueue.test` 仍通过 `mockListen.mock.calls[0][1]` 取 handler。

## 3. 备选方案与否决理由

- 不区分 surface：侧边 dock 与中央 tab 都挂载同一 `AgentChatTabView`，修复落在 hook 层，天然覆盖两条入口。
- **只修 bindSession 的绑定顺序（加 if 判断）**：能止血但两个创建者仍在；发送仍会产生第二条
  会话并泄漏进程，且任何新的异步写入者都会重新踩坑 → 否决。
- **去掉静默预开（YAGNI 最简）**：只剩一个创建者可消除竞态，但选 agent 后发首条消息前模型 /
  档位选择器缺席，属于已有产品行为回退 → 否决（保留预取但共享单飞）。
- **后端按 tab 去重**：后端不知道 tab 身份，需要新增客户端会话键协议；问题本质在前端有
  多个创建者，无需扩大契约 → 否决。

## 4. 兼容性与风险

- `SessionToken` 变为 `bindSession` 必填参数：生产调用点仅 3 处（静默预开、恢复、队列发送），
  队列发送改为不再绑定，其余两处已有 token；测试中 tokenless 调用改为传入 `currentToken()`。
- 既有测试需按新合同更新（见 implement.md）：尤其
  - `AgentChatTabView.test.tsx`「切换 agent 后发送消息不复用旧 sessionId」：mock 需为第二次
    `agent_chat_open` 返回新 id，并断言发送携带新 id（而不是旧实现下的 `undefined`）；
  - 静态接线护栏（composerWiring / configOptionsWiring）里的文件路径/断言随抽取更新；
  - `useLiveSessionActivity.test.ts` 中「ready 清 streaming」改为 no-op 契约。
- 不改 Rust 侧，无迁移与回滚数据风险；前端回滚即单提交 revert。
