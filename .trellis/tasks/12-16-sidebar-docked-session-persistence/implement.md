# Implement — dock-only 会话事实持久化

> 顺序即 commit 内的实现顺序：**每一步都保持可编译、可测**。后端先行（前端类型依赖 wire 字段存在）。

## 0 · 准备

- [x] `task.py start` 激活本任务（本文件写完后）。
- [x] 确认工作区干净：`git status --short`。
- [x] 读一遍将被改的四处「唯一判据」注释，避免把旧口径（布局派生）留在注释里：
  - `src/shared/selectors/liveSessionSelectors.ts`
  - `src/shared/hooks/useSessionsByUnit.ts`
  - `src/shared/store/editorTabSelectors.ts`
  - `.trellis/spec/frontend/state-management.md`「左侧列表只列「中心工作区」的会话」

## 1 · 后端 RED（先写失败测试）

`src-tauri/src/agent/chat/session_store.rs`
- [x] `docked_only_survives_a_roundtrip`：`save_cursor(docked_only = true)` → `load_cursor` /
      `list_restorable` 读回 `true`。
- [x] `an_old_database_gains_the_docked_only_column`：手工 `CREATE TABLE` 成「没有该列的旧形状」
      （同现有迁移用例的构造方式）→ `SqliteSessionStore::open` → 列存在且默认 0。
- [x] `docked_only_is_a_projection_column`：先存 `false`，再存 `true` → upsert 后是 `true`
      （漏进 `ON CONFLICT DO UPDATE` 列表就会静默保持旧值）。

`src-tauri/src/live_sessions/cursor.rs`
- [x] `from_entry` 拷贝 `docked_only`；`into_entry` 还原（恢复行仍是 `Stopped` 且带该事实）。
- [x] 断言它**不**在 `with_creation_fields_of` 里（用「旧行 false + 投影 true ⇒ 结果是 true」钉住）。

`src-tauri/src/live_sessions/registry.rs`（测试放在 `registry/tests.rs` 或同文件 `mod tests`）
- [x] `surface_entries_set_the_flag_and_persist`：注册条目 → `apply_surface_entries([(id,true)])`
      → 返回 `true`、条目 `docked_only == true`、store 行也是 `true`。
- [x] `same_value_is_a_no_op`：再次 `(id,true)` → 返回 `false` 且**版本号未变**（防自激环）。
- [x] `unknown_session_is_skipped`：未注册 id → 返回 `false`、不 panic、不写行。
- [x] `center_wins_on_the_next_write`：先 true 再 false → 落库为 false。

`src-tauri/src/live_sessions/view.rs`
- [x] 在既有 wire 形状用例里加 `dockedOnly` 断言（camelCase）。

## 2 · 后端 GREEN

- [x] `entry.rs`：`SessionEntry.docked_only: bool`（`new` 默认 false；文档写「前端写回的事实」）。
- [x] `cursor.rs`：`ResumeCursor.docked_only` + 两个方向投影。
- [x] `session_store.rs`：`CREATE TABLE` / `ADDED_COLUMNS` / `CURSOR_COLUMNS` / `row_to_cursor` /
      `save_cursor` INSERT + upsert 列表。
- [x] `registry.rs`：`apply_surface_entries(&[(String, bool)]) -> bool`（单次锁内置位 + 收集变化，
      出锁 `persist_entry` 写穿，有变化 `bump()` 一次）。
- [x] `commands.rs`：`SessionSurfaceEntry`（`serde(rename_all = "camelCase")`）+ `sync_live_session_surfaces`；
      `notify_if_changed(Some(&app_handle), …)`。
- [x] `lib.rs`：`neeko_invoke_handler!` 注册新命令。
- [x] 跑：`cargo test --manifest-path src-tauri/Cargo.toml --lib live_sessions` 与
      `cargo test --manifest-path src-tauri/Cargo.toml --lib session_store`。

## 3 · 前端 RED

`src/shared/selectors/__tests__/liveSessionSelectors.test.ts`
- [x] `isDockedOnlySession` 只读字段（true/false/缺省）。
- [x] `sessionsByUnit` / `selectLatestSessionForUnit` / `unitsWithListedActiveSession` 的新签名下，
      `dockedOnly: true` 的会话被排除；`false` 的照常列出。
- [x] 删掉旧参数相关用例（`dockedOnly` ref 数组），改成字段夹具。

`src/shared/store/__tests__/editorTabSelectors.test.ts`（或新增用例）
- [x] `selectSessionSurfaceEntries`：dock-only ⇒ true；中心 + dock 同开 ⇒ false；两条 tab 空间去重；
      没有 sessionId 的 tab（未创建会话）不产生条目；`selectSessionSurfaceKey` 对同一布局稳定、变化时不同。

`src/features/live-sessions/utils/__tests__/sessionSurfaceSync.test.ts`
- [x] 空布局 ⇒ 不发 IPC（启动不擦标记）。
- [x] dock-only tab ⇒ 发 `[{ sessionId, dockedOnly: true }]`；载荷不变不重复发。
- [x] 中心 tab ⇒ `false`；失败时下一次变化重发（mock 首次 reject）。

## 4 · 前端 GREEN

- [x] `shared/types/liveSessions.ts`：`dockedOnly: boolean`。
- [x] `shared/selectors/liveSessionSelectors.ts`：`isDockedOnlySession(session)` 读字段；
      三个函数去参数；文档改成「字段是唯一判据」。
- [x] `shared/hooks/useSessionsByUnit.ts` / `useUnitsWithActiveSession.ts`：删 editorStore 订阅与
      `parseSessionRefsKey` 依赖。
- [x] `shared/store/editorTabSelectors.ts`：删 `selectDockedOnlySessionRefs` /
      `selectDockedOnlySessionRefsKey`；加 `selectSessionSurfaceEntries` / `selectSessionSurfaceKey`
      （复用 `sessionRefsOfTab` + `DOCK_SLOTS`）。
- [x] `features/live-sessions/api/liveSessionsApi.ts`：`syncSessionSurfaces(entries)`。
- [x] `features/live-sessions/utils/sessionSurfaceSync.ts`：`installSessionSurfaceSync()`（订阅两 store、
      key 去抖、失败清 key）+ 导出到 `features/live-sessions/index.ts`（如需）。
- [x] `app/bootstrap/globalOwners.ts`：`preRender` owner `sessionSurfaceSync`。
- [x] `app/hooks/useDockBarOpenTab.ts`：删手抄过滤 + `selectLatestSessionForUnit` 少传一个实参。
- [x] 跑相关测试：`pnpm vitest run src/shared/selectors src/shared/store src/shared/hooks src/features/live-sessions src/app/hooks`。

## 5 · 文档

- [x] `.trellis/spec/frontend/state-management.md`「左侧列表只列「中心工作区」的会话」整节改写：
  - 判据 = `SessionView.dockedOnly`（**唯一**派生点是写回者 `selectSessionSurfaceEntries`）；
  - 表格保留但第三行改成「没有 tab（关闭后 / 重启恢复）→ 按上次写入的字段」（区分 dock / 中心）；
  - 删掉「`selectDockedOnlySessionRefs`」作为判据的描述，改为「布局 → 字段」的写回契约。
- [x] 若有 `docs/` 侧描述该判据，同步（`docs/ARCHITECTURE.md` 仅在确有相关内容时改）。

## 6 · 收尾

- [x] `pnpm check:quick`（只跑一次）。
- [x] 若 `check:quick` 未覆盖 Rust 测试，单独跑：`cargo test --manifest-path src-tauri/Cargo.toml --lib`。
- [x] 汇报：改动的文件清单、测试证据、以及「以下行为**未**改变」清单（中心恢复入口 / 团队过滤 / 终端机
      制 / conversation 历史）。

## 验证命令

```bash
# 后端（单测观察，不是门禁）
cargo test --manifest-path src-tauri/Cargo.toml --lib live_sessions
cargo test --manifest-path src-tauri/Cargo.toml --lib session_store

# 前端（单域观察）
pnpm vitest run src/shared/selectors/__tests__/liveSessionSelectors.test.ts
pnpm vitest run src/shared/store/__tests__/editorTabSelectors.test.ts
pnpm vitest run src/features/live-sessions/utils/__tests__/sessionSurfaceSync.test.ts

# 收尾门禁（唯一一次）
pnpm check:quick
```

## 评审门（自检清单）

- [x] 全仓只有**一个** `dockedOnly` 判据实现（读字段），没有第二处布局求差。
- [x] 前端不持有「后端当前标记」的副本（红线 17）。
- [x] 没有新增事件名 / 命令参数走既有 `SESSIONS_EVENT` 通道（红线 5）。
- [x] 命令层极薄：参数 + 调度 + notify（红线 6）。
- [x] 老库可平滑升级（幂等补列用例）。
- [x] 启动期绝不发「全部 false」载荷。

## 回滚点

- 后端整体（步骤 1–2）无消费者时也可独立提交/回退：字段默认 false，行为与今天一致。
- 前端判据切换（步骤 4）是唯一会改变可见性的提交；回退它即恢复旧行为（布局派生，重启后复发）。
