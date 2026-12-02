# 实施计划

> 顺序即依赖顺序：判据先落（可直测的纯函数）→ 注册表转移 → 接线 → 文档。
> 每步先红后绿；不跳步合并提交。

## 0. 准备

- [x] `python3 ./.trellis/scripts/task.py start 12-02-live-session-new-conversation`
- [x] 读 `src-tauri/AGENTS.md`（红线 1/3/6/7/9/10 适用）与
      `.trellis/spec/backend/live-sessions-state.md`、`agent-hooks-domain.md`、
      `session-title-domain.md`

## 1. 判据：`User` 标题跨换会话存活（C3）

- [x] `common/agent/title/` 新增 `survives_conversation_switch(source: TitleSource) -> bool`
      （`source == User`），与 `admit` / `should_upgrade` 同文件域
- [x] 单测：`User` ⇒ true；`Native` / `Prompt` / `Placeholder` ⇒ false
      （用表驱动，避免为四个变体写四段）
- [x] 跑 `cargo test survives_conversation_switch`

## 2. 注册表转移（C2）

- [x] `Registry::record_native_session_id(session_id, native_id, authoritative: bool)`
      返回 `NativeIdOutcome`（`Unknown` / `Unchanged` / `Recorded` / `Rebound` / `Rejected`）
- [x] 新增私有 `rebind_conversation(&mut SessionEntry, &str) -> bool`：
      换 id、`title`/`title_source` 回落到构造态（除非 `survives_conversation_switch`）、
      `turn = 0`、`observations.clear()`
- [x] 锁外收尾：落盘一次（闸门内重投影，既有 `persist_entry`）；`Rebound` 才 `bump()`
- [x] 注释改写：删掉「CLI 的同一条会话 native id 不会变」的错误前提，写清三层判据
      （同 id / 首次 / 不同且权威 / 不同但非权威）

测试（先写，确认 Red）：

- [x] `rebind_switches_native_id_and_resets_title`
- [x] `rebind_keeps_user_title_and_still_switches_id`
- [x] `informational_event_does_not_rebind`（断言旧 id 仍在 + 标题未回落）
- [x] `rebind_is_noop_for_the_same_native_id`（改造既有
      `native_session_id_is_recorded_once_without_bumping_the_version`，保留「首次不 bump」断言）
- [x] `rebind_clears_turn_coordinates`
- [x] `rebind_bumps_version_and_persists_the_new_id`
- [x] `rebind_rejects_unknown_session`

变异验证（一次性，跑完不留代码）：

- [x] `authoritative` 恒 `true` ⇒ `informational_event_does_not_rebind` 必须红
- [x] `authoritative` 恒 `false` ⇒ `rebind_switches_native_id_and_resets_title` 必须红

## 3. 接线（C1 的落点）

- [x] `wiring/hooks.rs::project`：`let authoritative = authoritative_signal(...).is_some();`
      算一次，分别用于 id 写入与 `match` 分派（不新增第二张事件表）
- [x] `resolve_title` 注释补「必须在 rebind 之后调用」的顺序契约（附失败形态：claude 面
      换会话后永不改名）

测试：

- [x] 接线用例：行已有旧标题 + `turn_started` 携带新 id 与新主题 ⇒ `title` 为新主题、
      `native_session_id` 为新 id（现象 B 的端到端锚点）
- [x] 回归：`turn_completed` 不带 topic + 新 id ⇒ 标题回落占位（不保留旧主题）

## 4. 持久化与重启路径

- [x] 确认 `persist_entry` 在 `Rebound` 分支被调用（写穿的是新 id）
- [x] `cursor.rs` 用例：`from_entry` → `into_entry` 往返保留**新** id
      （既有往返用例改造：把 `native` 换成改绑后的值）

## 5. 前端

- [x] **零改动**校验：`SessionView.nativeSessionId` 已在 wire 上，`TasksPanelWrapper` 消费；
      bump 后快照自动重拉。不新增任何前端判据（红线 17）
- [x] 用 `pnpm check:quick` 的前端部分确认没有类型漂移

## 6. 文档与 spec 同步（同一 diff）

- [x] `.trellis/spec/backend/agent-chat-transports.md`：§「点击会话行恢复：原生 id 只在后端」
      第 2 条「不进 wire 契约 / 不 bump」改写为「首次记录不 bump、改绑必须 bump」并给出消费点
- [x] `.trellis/spec/backend/live-sessions-state.md`：补「行 vs 会话」两层身份与 rebind 转移
- [x] `.trellis/spec/backend/session-title-domain.md`：补「换会话时 `User` 存活」这条判据
- [x] `.trellis/spec/backend/persistence-and-cache.md`：第 435 行「`native_session_id` 回填 |
      更新」处补「改绑也更新」
- [x] `src-tauri/src/live_sessions/registry.rs` 上方的模块级不变量列表补第 5 条（身份可改绑，
      但只由权威事件触发）

## 7. 收尾

- [x] `pnpm check:quick` 一次（唯一一次），绿（15 条护栏全过；改动只含 `.rs` ⇒ 前端单测 0 项）
- [x] `pnpm test:rust` 观察：3574 lib + 120 集成，0 failed（Rust 单测不在 quick 覆盖内）
- [ ] **真机手工验收**（四条验收标准，见 `prd.md`）：`/new` → 关 tab → 点行恢复；
      `/new` → 新一轮 → 标题；先改名再 `/new`；条件允许时覆盖第二个 CLI（claude 兼容面与 pi 两态）
- [ ] `python3 ./.trellis/scripts/add_session.py --title ... --commit ...`
- [ ] 不主动提交（等用户确认）

## 执行记录（2026-12-02）

变异验证（三条全部按预期变红，验证后立即还原）：

| 变异 | 结果 |
| --- | --- |
| `ReportAuthority::allows_rebind` 恒 `true` | `informational_report_cannot_rebind_the_conversation` 红（`left: Rebound, right: Rejected`） |
| 同上恒 `false` | `rebind_switches_native_id_and_resets_the_title` 与 `a_prompt_renames_the_row_after_the_cli_switched_conversations` 双红 |
| 把身份写入挪到 `resolve_title` **之后** | `a_prompt_renames_the_row_after_the_cli_switched_conversations` 红（顺序契约被钉住） |

实现与设计的偏差（一项，均为收敛而非扩张）：

1. 权威位用 `ReportAuthority` 枚举而不是 `bool` —— 调用点写 `Authoritative` 比写 `true` 更难误解，
   且「哪些事件算权威」的答案仍只有 `wiring::hooks::authoritative_signal` 一处。
2. 改绑时额外把 `state` 置 `Unverified`（非终态行）：`state` 是**本轮**的仲裁结论，新会话还没有
   任何观察 —— 保留旧结论会违反「`state == arbitrate(observations, turn)`」这条全局不变量。
3. 顺带纠正两处过期注释：`entry.rs` 与 spec 里「`native_session_id` 不进 wire 契约」已被
   `SessionView` + `work-items/utils/runStatus.ts` 的实现推翻。

## 回滚点

| 回滚到 | 影响 |
| --- | --- |
| 步骤 1 之后 | 纯新增函数 + 单测，无行为改变；直接 revert 单文件 |
| 步骤 2 之后 | 注册表已有新判据但无人传权威位 ⇒ 行为等同今天（`authoritative=false` 恒 Rejected）；安全中间态 |
| 步骤 3 之后 | 行为已生效；回滚需同时撤 wiring 与 registry |
