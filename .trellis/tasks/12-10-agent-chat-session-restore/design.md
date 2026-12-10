# Agent Chat 会话恢复设计

## 问题分层

| 问题 | 现状 | 根因 |
| --- | --- | --- |
| History 恢复竞态 | 先切 agent、再异步读历史/resume，lifecycle 可能另开 silent session 覆盖 | 多个异步写入 `sessionIdRef`，无 generation |
| 恢复事件不消费 | resume 返回前到达的 session_start 永远留在 pending buffer | restore 直接写 ref，未走 `flushPendingEvents` |
| 失败不可重试 | target 在 finally 无条件清除；历史失败被吞 | 无两阶段提交与错误态 |
| 切 tab 丢上下文 | 视图卸载时 `cancelAgentStream` 杀掉会话；重挂载再建新会话 | 「视图生命周期」被绑到「会话生命周期」 |

## Session owner（`useAgentSessionLifecycle`）

内部持有 `sessionIdRef`、`generationRef`、当前 agent。对外：

- `prepareExternalSession(agentId)`：`generation++`，取消并清空当前 live session，`primeAgentBaseline(agentId)` 抑制该次 agent 变化的 silent open，返回 `{ generation, agentId }` token。
- `bindSession(sid, token?)`：唯一写入点。校验 token 仍是当前 generation；写 `sessionIdRef`、tab data `sessionId`、调用 `flushPendingEvents(sid)`；过期 sid 立即 `cancelAgentStream` 并返回 false。
- `abortExternalSession(token)`：generation 匹配时清空绑定；token 名下若有已建 session 则取消。
- `isCurrent(token)`：generation/agent 仍匹配。
- `openSilentSession` 捕获当前 generation，返回后走 `bindSession`，不接受则取消后端 session。
- agent 变化 effect：进入时 `generation++`，再 discard + open；外部恢复已 prime 时该次不触发。

首次落定（`prevKey === ''`）若 `sessionIdRef` 已有值（tab 重挂载），**保留**该 session，不再 discard/open；只有没有 session 时才开 silent。

## 视图卸载不杀会话

- 删除 `useAgentChat` 里卸载时 `cancelAgentStream` 的 effect。
- 会话关闭仍由 `agentChatTabCleanup`（关 tab）负责；应用退出由 `session_lifecycle` 负责。
- 重挂载后 `sessionIdRef` 从 tab data 恢复，事件监听重新挂上，后续事件继续追加。
- 切走期间到达的事件会丢失（无监听者）：在视图不可见时发生的部分输出不可回放。这是本迭代的已知限制，记录在 PRD「已知限制」；不新增全局缓存层。
- 为减少「回来时仍在跑却显示空闲」的误导：挂载/会话变化时读 live-sessions 快照（后端事实，非镜像），若该 chat session `state` 为 `running`/`awaitingApproval` 则 `setStreaming(true)`。

## Restore 两阶段提交（`useChatRestore`）

调用方注入 owner（`prepareExternalSession` / `bindSession` / `abortExternalSession` / `isCurrent`），restore 不再直接写 `sessionIdRef`。

```text
if (restoring) return                       // 单飞
token = prepareExternalSession(targetAgent)
try:
  history = await getConversationMessages(meta.id)   // 分页
  if (!isCurrent(token)) abort
  sid = await resumeAgentChat(target, nativeSessionId)
  if (!bindSession(sid, token)) throw Stale
  setMessages(convertHistory(history)); setSelectedModel(targetModel)
  clear resume target; setRestoring(false)
catch:
  abortExternalSession(token)
  setRestoreError(message); setRestoring(false)     // target 保留，可 Retry
```

- 历史失败不回退到「半成功」：不启动 resume，保留 target/error。
- `restoring` 期间 ResumeList 按钮 disabled；自动恢复 effect 用 `doneRef` 只跑一次，重试走用户点击。
- 自动恢复不再以 `messageCount > 0` 直接跳过仍存在的 target：target 只有成功 commit 后才清。

## UI

- `AgentChatTabView`：`restoring` 时以 RestoreBanner 替代 composer（草稿已持久化在 tab data，不会丢）；`restoreError` 显示错误与 Retry。
- `ResumeList`：增加 `restoring` 属性，禁用恢复项并显示加载文案。

## 测试

- lifecycle：deferred open 迟到 → 取消且不绑定；prepare 取消旧 session；bind 触发 pending drain；首次挂载已有 session 不 discard。
- restore：重复点击单飞；历史失败不 resume；resume 失败清理并保留 target；成功后 messages/model/session 原子提交并清 target；token 失效不提交。
- view：restoring 时 composer 不渲染；live 快照 running 时重挂载 streaming=true。

## 恢复列表必须先扫描（2026-12 实测修正）

空 Chat 的「恢复上次对话」读的是 conversation **索引**，而索引只由 `scan_conversations` 写入。
原实现只 `list_conversations(unit)`：从未打开过 History 的项目（索引里没有该项目的行）永远是空列表，
即使 agent 原生存储里已有会话文件（实测：`~/.pi/agent/sessions/--…tomgs-go--/` 有文件，
`conversation-index.json` 无该项目条目）。

修复：`loadResumableList` 先 `scanConversations(undefined, projectId)`（按**项目**扫全部注册根，
list 再按单元过滤），带 5s 级节流；扫描失败**不**阻断列表（缓存里可能已有上次扫描的行）。
