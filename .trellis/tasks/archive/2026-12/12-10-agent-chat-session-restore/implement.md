# Agent Chat 会话恢复执行计划

1. [x] lifecycle 先写 deferred 测试：旧 `openAgentChat` 迟到不得覆盖新 session 且被 cancel；`prepareExternalSession` 取消旧 session；`bindSession` 触发 pending drain；首次挂载已有 session 不 discard/open。
2. [x] 实现 generation/token、`prepareExternalSession` / `bindSession` / `abortExternalSession` / `isCurrent`；所有绑定收敛到 `bindSession`。
3. [x] 删除 `useAgentChat` 卸载时 cancel 会话的 effect；关 tab 仍由 `agentChatTabCleanup` 取消。
4. [x] 重挂载时从 live-sessions 快照读取该 chat session 状态，running/awaitingApproval → `setStreaming(true)`。
5. [x] 为 `useChatRestore` 增加 `restoring`/`restoreError`/token 单飞与两阶段提交测试（先 Red）。
6. [x] 改 `useChatRestore`：owner 注入、分页历史 + resume 成功后原子 commit、失败保留 target/error、成功才清 target、`doneRef` 只自动跑一次。
7. [x] UI：`ResumeList` 支持 restoring 禁用态；`AgentChatTabView` restoring 时显示 RestoreBanner 替代 composer，错误时显示 Retry。
8. [x] 补 AgentChatTabView 重挂载/恢复事件序列测试，跑窄测：
   - `pnpm vitest run src/features/agent-chat/hooks`
   - `pnpm vitest run src/features/agent-chat/components`
9. [x] 不跑 `pnpm check:quick`（父任务收尾统一跑），不提交代码；汇报改动与测试结果。
10. [x] 修复「左侧会话列表重复打开 Agent Chat」：
    - 侧栏 chat 会话行重建（`recreateSessionTab`）写入持久 `sourceSessionId`；
      `planSessionActivation` 命中它时只激活，不再重复建空 tab。
    - 历史列表「Open in Agent Chat」先查当前空间：`resume*` 命中，或持久 `conversationId`
      命中且 tab 的 chat 会话仍在 live 快照里 → `activateTab`；重启残留的旧 tab 不复用
      （否则激活一个没有历史、也续写不了的页面），仍新建 + 走恢复。恢复成功后 `conversationId`
      保留，`resume*` 仍一次性清空。
    - `conversationInUse` 把 `conversationId` 纳入「使用中 / 需关闭」判据（恢复后删除保护不再失明）。
    - 测试：`ConversationsPanelWrapper.wiring` 连点两次只有一条 tab；`sessionActivationPlan` /
      `sessionTabFactory` / `conversationInUse` 各自先红后绿（已做变异验证）。
11. [x] 修复「点击左侧会话打开 Agent Chat 不恢复内容」：
    - `recreateSessionTab` 的 chat 分支：已结束 / 未知状态 → 写
      `conversationId + resumeConversationId + resumeNativeSessionId`（由 `conversationIdOf`
      铸造），新 tab 自动拉历史 + 原生 resume；`ready` / `isBusySession` → 写 `sessionId`
      接回同一会话；无 `nativeSessionId` 才退回空 tab。
    - `useChatRestore.restoreConversation`：历史读取失败时按 `(agentId, projectId)` 补扫一次
      再重试；第二次仍失败才走原失败路径（不 resume / 不 bind / target 保留）。
    - 测试：`sessionTabFactory.test.ts` 覆盖 ended/live/no-native 三条分支；
      `useChatRestore.test.ts` 覆盖「索引未命中 → 补扫 → 成功」与「补扫后仍失败」；
      变异验证：去掉 resume 目标 / 去掉补扫调用都会红。
12. [x] 修复「点了还是白纸 + 没有选中态」：
    - `planSessionActivation` 新增 `restore`：命中旧版本空重建 tab（只有 `sourceSessionId`，
      可能绑着无关 silent 会话）且会话有原生 id 时，不激活白纸，而是由 `useActivateSession`
      把 `chatRestoreIdentity` 补写进**同一条** tab 再激活（真机日志：点击后只发
      `agent_chat_open`，没有 `agent_chat_resume`）。
    - `chatRestoreIdentity` 抽成 `sessionTabFactory` 的单一铸造点（recreate 与 upgrade 共用）。
    - `selectActiveSessionRefs` 把 `sourceSessionId` 纳入 chat 会话 ref（排在 `sessionId` 前、
      相等去重），恢复期间/完成后侧栏被点的行才显示选中态。
    - 测试：`useActivateSession.test.ts`（旧 tab 原地升级 / 已带目标只激活）、
      `sessionActivationPlan.test.ts`（restore 判定）、`editorTabSelectors.test.ts`
      （source ref 顺序与去重）；变异验证：去掉 restore 分支或 source ref 都会红。
13. [x] 找到并修复「点了还是白纸」的根因（后端地址缺失）：
    - `agent_sessions.db` 证明 chat 行 `native_session_id` 恒为空 → 前端`chatRestoreIdentity`
      返回 `null`，任何前端恢复逻辑都拿不到地址。
    - `ChatRegistration` 增加 `native_session_id`；`spawn_session_pipeline` 在 session
      移交事件泵**之前**取 `resume_id()` 并写进 `SessionEntry`
      （`SessionEntry::with_native_session_id` 是唯一写入点）。
    - 测试：`wiring::chat::tests::chat_registration_carries_the_native_session_id`（变异验证：
      去掉 builder 写入即红）；`cargo test agent::chat` 376 passed / 5 ignored。
    - 已知边界：本修复前落库的 chat 行没有 native id 且无法回填；需要重启 dev 后端，并用
      **新建的 chat** 验证「左侧点回来 → 历史 + resume」。
14. [x] History（会话列表）的「切换」与选中态：
    - 整行点击只读查看器：按 `conversationViewerTabRefs` 复用当前空间的同一条 tab
      （旧实现每次 `crypto.randomUUID()` 新建，点 A→B→A 得到三份 A）。
    - 行内「Open in Agent Chat」/ Resume：先 `setActiveId(meta.id)` 再交给容器层，
      行内入口也有选中态（旧实现只有整行点击才更新 activeId）。
    - 测试：`ConversationsPanelWrapper.wiring`（查看器连点两次只有一条 tab）、
      `ConversationPanel.test.tsx`（chat 入口点击后行高亮）；两处均做变异验证。
15. [x] 左侧项目会话列表：中心终端 + 右栏 Agent Chat 同时存在时，切到 chat 不亮：
    - 根因：`selectActiveSessionRefs` 固定「中心前台 → dock 前台」顺序；默认布局恰是终端在中心、
      chat 停靠右栏，于是 chat 行永远排在后面（`UnitSessionList` 只认第一条命中）。
    - 修复：`editorStore.lastTabActivation`（`activateTab` / `setActiveGroup` 写入，不持久化）让
      被用户点中的 tab 排最前；缺省仍是中心优先（旧快照语义不变）。
    - 测试：`UnitSessionList.test.tsx`（dock chat 主动激活 ⇒ chat 行 `row-current`，终端行熄灭）、
      `editorTabSelectors.test.ts`（last activation 重排）；变异验证：不写 last activation /
      不重排都会红。
16. [x] 切换会话时把输入焦点（光标）一同切过去：
    - `RichComposer`：`lastTabActivation` 命中本 tab 时 `editor.commands.focus('end')`
      （rAF 一帧，避开挂载首帧）；从侧栏 / 终端切到 chat 后可直接打字。
    - `TerminalView`：`lastTabActivation` 命中本 tab 时 `term.focus()` —— 已经挂载的分屏 /
      pinned 终端不会重挂载，因而不会走 attach 的首次 focus。
    - 两者都只在「本 tab 是激活目标」时动作，pinned 常驻不抢另一侧的焦点。
    - 测试：`RichComposer.test.tsx`（激活聚焦 / 别的 tab 不抢）、
      `TerminalView.activationFocus.test.tsx`（激活聚焦 / 别的 tab 不抢）；
      变异验证：删掉任一 focus effect 都会红。
