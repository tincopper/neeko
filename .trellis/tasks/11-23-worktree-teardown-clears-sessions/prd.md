# 删除 worktree 前先清掉该单元的 live sessions

## Goal

删除一个 linked worktree 时，侧栏里属于该单元（`WorkspaceSession.of(projectId, worktreePath)`）的
live sessions **今天一条都不会被拆掉**：worktree 先被 `git worktree remove --force` 移除，会话条目
留在注册表与 `agent_sessions.db` 里，`workspaceKey` 指向一个已不存在的路径。

用户要的行为（2026-11-23 验收口径）：**确认删除后，先把该单元下的会话列表删掉，再移除 worktree**。

## 现状（可指到文件的事实）

| # | 事实 | 位置 |
| --- | --- | --- |
| 1 | 删除只做「回收 PTY 缓存 → `removeWorktree` → 作废槽位 → 删分支」，**从不结束/摘除会话条目** | `src/features/project/hooks/useWorktreeListActions.ts:38`（`performRemove`） |
| 2 | `cleanupTerminalsForTabKey` 只销毁**前端** PTY 缓存，不通知注册表 | `src/features/terminal/components/terminalTabCleanup.ts:41` |
| 3 | 「删除一条会话」的唯一编排是 `delete_session`：结束进程（按归属探测）→ `unregister_and_notify`（摘条目 + 删持久化行）；团队成员会话在停进程**之前**判 `Conflict` | `src-tauri/src/app/session_lifecycle.rs:76`、`100` |
| 4 | 注册表按 `workspaceKey` 等值分组（`sessionsByUnit` 只回 `isListedSession` 的那些，未命名/无输入的条目不在侧栏出现） | `src/shared/selectors/liveSessionSelectors.ts:155`、`src-tauri/src/live_sessions/registry.rs:568` |
| 5 | spec 早已声明「销毁单元 ⇒ 注销条目」，但 worktree 删除这条路径**没有实现**它 | `.trellis/spec/backend/agent-chat-transports.md:180`（表第 3 行） |
| 6 | WSL/SSH 侧栏的删除是 fire-and-forget，连 PTY 回收都没有 | `src/features/connection/hooks/useConnectionWorktreeActions.ts`（`remove`） |
| 7 | 团队绑定的工作区**就是项目的某棵树**，成员会话带 `TeamMember` 归属 | `src-tauri/src/app/team_executor.rs:232` |

后果：删完之后条目成了孤儿 —— 侧栏没有行能挂它（worktree 行已经不在清单里），但它仍占着
`agent_sessions.db` 的持久化行，下次启动被原样恢复成同一批孤儿行；如果该单元还有活进程，
那是一个在已删除目录里继续跑的、用户再也点不到的会话。

## Requirements

### R1 · 删除前先拆该单元的会话

- 删除确认后，**先**拆除该单元的全部 live sessions，**再** `git worktree remove`。
- 「全部」= 注册表里 `workspaceKey` 等于该单元 key 的**所有**条目（不只是侧栏列出来的：
  未命名 / 无输入 / 已停止的条目同样清掉，否则它们会在库里/后续快照里复活）。
- 拆除语义复用 `delete_session`（结束进程 → 摘条目 → 删持久化行），**不写第二份终止逻辑**。

### R2 · 团队成员会话 = 整体拒绝（一个都不动）

- 该单元只要有一条 `SessionAttribution::TeamMember` 会话，整个删除**中止**：
  `AppError::Conflict`，可读文案指明「先在团队面板关闭该团队」。
- 中止时**不结束进程、不摘任何条目、不删 worktree**（一条都不能动 —— 部分删除比不删更糟）。
- 理由：成员生命周期只能由团队域结束（既有归属门，`team_member_refusal`），侧栏不是第二条入口。

### R3 · tab 空间一起收掉

- 拆除会话前先把该单元的 tab 空间关掉（`closeAllEditorTabs`：关 tab + 销毁 PTY 缓存 +
  清 `editorStore.tabs[key]`），替掉现在的 `cleanupTerminalsForTabKey`（它只做一半，留下孤儿 tab）。
- 顺序固定：**关 tab → 后端删条目 → 删 worktree**。反过来会命中后端「未知会话」告警
  （`delete_live_session` 的前置条件，见 `sessionRowActions.deleteSession` 的文档）。

### R4 · 两侧栏一致

- 本地侧栏（`useWorktreeListActions`）与 WSL/SSH 侧栏（`useConnectionWorktreeActions`）
  走**同一条**拆除实现（不允许各写一遍顺序）。
- 远端删除从 fire-and-forget 改为 await：失败要能阻止 `removeWorktree`（否则又是「会话没了、
  树没删掉」或反过来）。

### R4' · 改名 = 会话跟着搬（2026-11-23 二轮，取代一版的「先拆再改名」）

- 改名换的是单元身份（路径是 `WorkspaceKey` 的第二分量），但用户要的是**改名后 agent 继续跑**：
  会话条目、持久化行、tab 空间、终端缓存四份状态一起搬到新地址（design §8）。
- 顺序：`git worktree move` **先**到位 → 后端归一 + 搬条目（返回 canonical）→ 前端搬 tab 空间与
  终端缓存。反过来会在即将不存在的旧路径上归一。
- 迁移失败时按删除口径 best-effort 收尾再上抛（绝不留旧 key 的孤儿）；树**已经**改名成功，
  因此槽位作废 / 激活态回落 / 列表刷新不得因为迁移失败而跳过。
- 团队的 `workspace_worktree` **也**跟着改（2026-11-23 三轮，见 design §9）：组合根
  `app::unit_rename::move_unit` 在搬会话之后调 `TeamManager::retarget_workspace`（同一把写锁内
  改库 + 镜像 + 审计，脉冲触发前端刷新）。团队侧失败只 `log::warn!`，不回滚已成功的会话搬家。

### R5 · 失败策略

| 失败点 | 行为 |
| --- | --- |
| 会话拆除报错（含 Conflict） | 中止，不删 worktree，槽位/激活态不动，toast 报错 |
| 会话拆除成功但 worktree 删除失败 | 保持既有行为：作废槽位**不**发生（`removeWorktree` 抛错即中止后续），toast 报错；会话已不可恢复，属可接受损失（agent 自己的 transcript 仍在磁盘，History 里能看到） |

## Acceptance Criteria

- **AC1**：某单元有 2 条 live sessions、兄弟单元（主仓）有 1 条 —— 删除该 worktree 后：
  该单元 key 下 0 条，主仓那条完好，`agent_sessions.db` 里不留该单元的行（重启不再恢复）。
- **AC2**：该单元有团队成员会话时，删除**完全中止**：注册表条目数不变、worktree 未被删、前端弹
  Conflict 文案。
- **AC3**：调用顺序在前端被钉住 —— `closeAllEditorTabs(unitKey)` → 拆会话 → `removeWorktree`
  （`invocationCallOrder` 断言）。
- **AC4**：本地与远端两条删除路径都调用同一个拆除入口（同一 util，行内无第二份顺序）。
- **AC6**：改名同样先拆会话再 `rename_worktree`（顺序断言），拆除失败即不改名；结束条数进 toast。
- **AC5**：`pnpm check:quick` 绿（含 eslint/tsc/clippy/仓库护栏）。

## 非目标

- **agent 原生 transcript 的路径编码**：各 CLI 把 cwd 编进文件名，那是 CLI 的事实，不由我们改写。
- History / agent-chat 恢复列表里的**历史会话**（`ConversationMeta`，按路径前缀归属）：本任务不删
  transcript 文件，也不改 `UnitScope` 归属规则。
- 删除磁盘上的 agent 原生 transcript（那走 `delete_conversation`，另一条能力）。
- 无人值守地清理历史遗留孤儿条目（一次迁移 / GC）—— 本任务只保证「今后删除不再制造孤儿」。
