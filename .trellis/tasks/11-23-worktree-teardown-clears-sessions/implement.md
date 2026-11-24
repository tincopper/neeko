# Implement — 删除 worktree 前先清掉该单元的 live sessions

三片，每片自带红→绿与验证命令。顺序：**后端命令先行**（前端拿到可用的 IPC 再接线），
**两侧栏接线在后**（改完即端到端可用）。

## Slice A · 后端：`delete_unit_sessions`（先红后绿）

- [ ] **Red** `src-tauri/src/app/session_lifecycle.rs` 的 `#[cfg(test)] mod tests` 补四条
      （复用既有 `Fixture { registry, router, chat }`，新会话注册在第 2 个单元
      `WorkspaceSession::of("p1", Some("/proj-wt"))`）：
  - [ ] `delete_unit_sessions_clears_only_that_unit` —— 该单元 2 条 + 主仓 1 条 ⇒ 返回 2，
        剩 1 条且是主仓那条。
  - [ ] `delete_unit_sessions_refuses_when_a_team_member_lives_there` —— 该单元 1 条用户 +
        1 条成员会话 ⇒ `Err(AppError::Conflict(_))`，**两条都还在**（一条都没动）；
        文案能独立读懂并指向团队面板。
  - [ ] `delete_unit_sessions_leaves_the_persistent_rows_empty` —— 用共享 `SqliteSessionStore`：
        删除后 `Registry::new(store).restore_from_store() == 0`（重启不复活孤儿行）。
  - [ ] `delete_unit_sessions_on_an_empty_unit_is_zero` —— 返回 0、版本号不 bump（幂等）。
- [ ] **Green** `session_lifecycle.rs` 新增：
  - `pub(crate) async fn delete_unit_sessions_in(registry, router, chat, app, workspace) -> Result<u32, AppError>`
    （编排：快照过滤 `entry.workspace.key() == workspace.key()` → **先**归属门 → 逐条
    `delete_session` → 累计条数）；
  - `#[tauri::command] pub async fn delete_unit_sessions(workspace: WorkspaceSession, state, app_handle)`
    （红线 6：只拆参数与透传）；
  - 成员会话拒绝文案常量（与 `team_member_refusal()` 并列，措辞不同：这条说的是
    「这棵树里还有团队成员会话，先去团队面板关掉」）。
- [ ] `src-tauri/src/lib.rs`：在 `delete_live_session` 旁注册
      `$crate::app::session_lifecycle::delete_unit_sessions`。
- [ ] 验证：`cd src-tauri && cargo test delete_unit_sessions`
      → 另跑 `cargo clippy --all-targets -- -D warnings`。

**不许**：改 `src-tauri/src/git/commands/worktree.rs`（`remove_worktree` 原样保留，
`check_workspace_identity` 的写命令收口判据依赖它在 `git/commands/` 下）。
**不许**：在 `live_sessions::Registry` 上加 `delete_all(workspace)` 这类跨生产者方法 ——
终止编排属组合根（见 `app/session_lifecycle` 模块文档）。

## Slice B · 前端：IPC + 唯一 util

- [ ] **Red** `src/features/live-sessions/utils/__tests__/sessionRowActions.test.ts` 补：
  - [ ] `deleteUnitSessions` 先关 tab 空间（`useEditorStore.tabs[key]` 清空）再调 IPC；
  - [ ] IPC 拒（成员会话）时错误上抛，**不再**尝试第二次；
  - [ ] 返回值是后端给的条数（透传，不在前端重算）。
- [ ] **Green**：
  - `api/liveSessionsApi.ts` 新增 `deleteUnitLiveSessions(workspace: WorkspaceSession): Promise<number>`
    → `invoke<number>('delete_unit_sessions', { workspace })`（含「为什么是地址对象」的注释）；
  - `utils/sessionRowActions.ts` 新增 `deleteUnitSessions(workspace)`：
    `closeAllEditorTabs(workspace.key)` → `deleteUnitLiveSessions(workspace)`；
  - `src/features/live-sessions/index.ts` 门面导出 `deleteUnitSessions`。
- [ ] 验证：`pnpm vitest run src/features/live-sessions/utils/__tests__/sessionRowActions.test.ts`

## Slice C · 两侧栏接线（顺序只在 util 里）

- [ ] **Red** `src/features/project/components/__tests__/WorktreeList.test.tsx`：
  - [ ] 现有「删除后槽位作废 + 激活态回落」用例改断言：`deleteUnitSessions` 被调用一次，
        且 `invocationCallOrder` 早于 `removeWorktree`；
        删掉 `cleanupTerminalsForTabKey` 断言（它已被 `closeAllEditorTabs` 取代，
        后者在 util 内部，属 B 片的断言面）。
  - [ ] 新增：`deleteUnitSessions` reject（成员会话）⇒ `removeWorktree` **未**调用、
        槽位仍在、toast 报错文案。
  - [ ] 现有「`removeWorktree` 失败不作废槽位」用例保持绿。
- [ ] **Red** `src/features/connection/components/__tests__/ConnectionProjectCard.test.tsx`
      （或就近的 hook 测试）：远端删除先 `deleteUnitSessions` 再 `removeWorktree`，
      前者失败时后者不调用。
- [x] **Green**：
  - `useWorktreeListActions.performRemove`：`cleanupTerminalsForTabKey(...)` + `removeWorktree`
    → `await deleteUnitSessions(unit)` → `await removeWorktree(...)`；其后逻辑（槽位作废 /
    单点 `clearActiveWorkspace` / `deleteBranch` / 800ms 前的 450ms 等待）**原样不动**；
    文档注释更新为「关 tab 空间 + 拆会话 → 删树」的顺序契约。
  - `useConnectionWorktreeActions.remove` 改为 `async`：`await deleteUnitSessions(unit)` →
    `await removeWorktree(...)`；保留 `logTag` 的 console.error 形式（失败不上抛，
    由 `useWorktreeRowState` 吞）。
  - **改名同一口径（R4'）**：`useWorktreeListActions.rename` 与 `useConnectionWorktreeActions.rename`
    都是 `await deleteUnitSessions(oldUnit)` → `renameWorktree(...)`；本地侧对 `ended > 0`
    输出一条 info toast（改名没有确认弹窗，销毁必须可见）。测试补两条：顺序断言 +
    「拆除失败 ⇒ 不改名」。
- [ ] 验证：`pnpm vitest run src/features/project/components/__tests__/WorktreeList.test.tsx src/features/connection`

## Slice D · 文档与收尾

- [ ] `.trellis/spec/backend/agent-chat-transports.md`：把「销毁单元 / 清 tab 空间」那行补上
      入口名（`app::session_lifecycle::delete_unit_sessions`）与「先关 tab → 再拆条目」的顺序。
- [ ] `.trellis/spec/frontend/state-management.md`：侧栏删除单元时的收口清单补「会话条目 + tab 空间
      （`deleteUnitSessions`）」，并注明它必须在 `remove_worktree` 之前。
- [ ] `pnpm check:quick`（**只在收尾跑一次**）。

## 门禁与回滚点

| 门 | 内容 |
| --- | --- |
| 静态 | eslint / tsc / rustfmt / clippy + 仓库护栏（`checks/` 全量，含 `check_workspace_identity`、`check_workspace_session_addressing`、`check_component_size`） |
| 单测 | Rust `cargo test delete_unit_sessions`；前端两个测试文件（`check:quick` 的「改动文件相关」覆盖范围内） |
| 回滚 | Slice C 两个 hook 回退即恢复旧行为；Slice A/B 无人调用时是无副作用的死代码，可保留到下次 |

## 明确不做

- 不碰 `rename_worktree`（同类孤儿问题，另开任务）。
- 不删磁盘 transcript（`delete_conversation` 那条能力与本任务无关）。
- 不为历史遗留孤儿行写迁移：`delete_unit_sessions` 是幂等的，可在后续任务里按单元清扫。
