# Implement：无会话注释翻译与 hook 静音

## 前置阅读

- `src-tauri/AGENTS.md` 与 `src/AGENTS.md`（已读；改码前确认红线 1/2/3/5/6/9/13）。
- `src-tauri/src/common/executor/collect.rs`、`src-tauri/src/core/exec.rs`、`src-tauri/src/common/identity_env.rs`。
- `src-tauri/src/agent/chat/adapter/opencode/{adapter.rs,protocol.rs,request.rs,mod.rs}`、`src-tauri/src/agent/chat/events.rs`、`src-tauri/src/agent/chat/manager.rs`（不调用它）。
- `src-tauri/src/agent/hooks/ingest/{dispatch.rs,event.rs,attribution.rs}`、`templates/*` 与 `templates/tests.rs`。
- `src-tauri/src/conversation/adapters/opencode/{v1.rs,v2.rs,v2/query.rs,tests.rs}`（确定 SQL/行过滤单点）。
- `src/features/editor/translation/{tauriTurn.ts,pipeline.ts}` 与 `src/features/editor/comment/translateSegments.ts`（确认 `signal.aborted` 时 turn reject 是否走 abort 分支而不计失败）。
- 若 `isTranslatableAgent` 变动涉及 `useDocumentTranslation` / `CommentTranslationButton` 测试，先跑 `pnpm vitest run` 对应文件确认基线绿。

## 顺序（TDD：每步先 Red 再 Green）

### Step 1：基础设施 stdin 采集与 `identity_env`
1. 写测试：`collect_child_output_stdin_cancellable`（stdin 完整收到且 EOF、cancel 调 kill 返回 Killed）→ Red（函数不存在编译失败即 Red）。
2. 实现 `collect.rs` 函数 + `common/executor/mod.rs` 导出 + `core/exec.rs` `run_stdin_cancellable` facade（强制 `kill_tree`）→ Green。
3. `identity_env.rs` 加 `NEEKO_HOOK_SILENT` + 进 `AMBIENT_KEYS`，先改单测期望为 7 → Red → 加常量 → Green。

### Step 2：Hook 静音（模板 + 服务端闸门）
1. `templates/tests.rs` 写 5 模板守卫断言 + pi/omp `syncSessionName` 守卫断言 → Red。
2. 改 5 个模板 HTTP 出口守卫（`neeko-report.mjs` 最早返回不读 stdin；pi/omp 的 `post` 和 `syncSessionName` 都加）→ Green。检查 `install` 相关测试（模板 hash/锚点）是否通过。
3. `translation` 目录迁移与 `mute.rs`（先写 `MuteRegistry` 与 `is_suppressed_hook` 纯逻辑测试 → Red → 实现 → Green）。
4. 接线 `hooks/ingest/dispatch.rs::via_blocking_pool` 在 spawn_blocking 前丢弃静音事件；跑 `hooks` 与 `ingest` 测试确认无回归（注意 `attribution.rs` / `dispatch.rs` 既有 `tr_` 用例若有需同步）。

### Step 3：Profile 与一次性会话驱动纯逻辑
1. `profile.rs`：`HeadlessProfile` 表 + `profile_for_command_or_id` + `build_headless_args` + `clean_text` + `parse_codex_jsonl` —— 全部先写纯函数单测确认 Red → 实现 → Green。
2. `process_once.rs`：组装 program/env（过滤并注入 `NEEKO_HOOK_SILENT`）+ `core::exec::run_stdin_cancellable` + `timed_out` 标记区分超时/取消 → 提取纯 env 构造函数单测 + 状态映射测试。
3. `AgentContext` 增加 `ephemeral: bool`（24 处构造点机械补 `ephemeral: false`，`cargo check --tests` 找漏）。
4. `session_once.rs`：先写假 `AgentSession` 驱动测试（文本聚合、Error、TurnEnd reason、RequestApproval reject、cancel/超时清理回调）→ Red → 实现 `drive_turn_to_text` + `run_ephemeral_session_turn` → Green。

### Step 4：OpenCode 协议/删除/扫描过滤
1. `protocol.rs` 加 `session_delete_path` 与 `session_create_body` ephemeral 分支（先写 V1/V2 测试 → Red → Green）；`OPENCODE_TRANSLATE_SESSION_TITLE` 常量放 `common/agent` 单点。
2. `ServeAdapter` 加 `pub(crate) async fn delete_serve_session(&self, session_id: &str)`（5s timeout、HTTP/HTML 检查）；`session_once` OpenCode cleanup 调用它。
3. `OpenCodeAdapter` v1/v2 meta 扫描过滤 `[neeko-translate]` 标题（先写 SQLite fixture 测试确认 Red → 实现 → Green）；确认 `parse_all_metas_for_project` / 单条 meta 查询等出口都过滤。

### Step 5：Commands 与旧 `translation_stream` 清理
1. `translation/service.rs` 实现在途 `RUNS` 表 + `translation_run_once` / `translation_cancel`；写注册/取消/重复 runId 拒绝/未知 cancel 幂等单测。
2. `translation.rs` 旧文件迁移完毕（删除旧 `translation_stream` 与内嵌旧测试或迁为等价新测试）；`src-tauri/src/lib.rs` 替换命令注册。
3. `agent/chat/events.rs` 删除 `TRANSLATION_EVENT`；`commands.rs` 相关 doc 注释顺带更新。

### Step 6：前端改造与测试迁移（TDD）
1. 先改/写失败测试：`tauriTurn.test.ts`（新）、`TranslationView.test.tsx`、`sessionsEventConstant.test.ts`、`isTranslatableAgent` 相关测试 → 确认 Red。
2. 改 `translationApi.ts`、`tauriTurn.ts`、`src/shared/events.ts`（删 `TRANSLATION_EVENT`）、`src/shared/utils/agents.ts` → Green。

### Step 7：全量相关回归与收尾
1. `cd src-tauri && cargo test translation mute profile session_once collect identity_env hooks conversation::adapters::opencode agent::chat`（再跑 `cargo test --lib` 视耗时决定，确保无跨模块编译/测试破坏）。
2. `cd src-tauri && cargo clippy --all-targets`（或按仓库 clippy 脚本参数，见 `package.json` / `tools/guards`）+ `cargo fmt --check`（只对自己改动文件跑 `cargo fmt --check` 或 `rustfmt` 前先确认仓库 fmt 基线）。
3. 做 design §3 的 4 项变异验证并记录结果。
4. 前端跑 `pnpm vitest run` 相关目录后，收尾跑一次 `pnpm check:quick`。
5. 同步 `.trellis/spec/frontend/comment-translation.md`（新增「无会话执行与 hook 静音」小节，更新 §6b 入口说明中如有涉及链路描述）及必要的 backend spec（`.trellis/spec/backend/` 若 `agent-chat-transports.md` 或 hook spec 提到 `translation_stream` / `TRANSLATION_EVENT` 需同步 grep 检查并更新）。
6. 报告验收结果；**不主动提交业务代码**（spec/代码留工作树交用户审查，或按用户指示处理）；任务归档与 journal 按主会话统一安排。

## 风险点与回滚

- **`tr_` 前缀 drop 在 `via_blocking_pool` 的影响面**：正常 PTY 终端会话的 `neeko_session_id` 来自 `live_sessions` / PTY session id（非 `tr_` 前缀），不受影响；`translation_stream` 是唯一产生 `tr_` 的通道，已移除，历史残留运行中的旧 `tr_` 进程不再发事件（重启生效）。
- **Pi `-p` stdin 阻塞**：必须写 stdin 后 `shutdown()`（EOF）并 drop writer；`collect_child_output_stdin_cancellable` 用 `join!` 与读 stdout/stderr 并发执行避免管道互堵。
- **Codex `-c notify=[]` 参数位置**：作为独立两个 argv 元素 `"-c"` 与 `"notify=[]"` 传入，位于末尾 `-`（stdin prompt 标记）之前。
- **OpenCode 权限 `deny` 字段值**：若实测 `serve` 对 `permission`/`permissions` 的 `deny` 值 schema 有差异，`permission_reply_body` 已有 `reject` 回复机制在 `drive_turn_to_text` 兜底 `Approve{allow:false}`（内部会转成协议对应的 `reject`），双保险不会卡审批。
- **回滚**：整组改动集中在 `translation/`、`opencode/`、`hooks/`、`common/identity_env.rs`、`collect.rs`/`core/exec.rs` 与前端 4 个小文件；`git checkout -- <files>` 即可回到会话式 `translation_stream`（注意 `AgentContext.ephemeral` 为纯新增字段，回滚需整体 revert 本任务 diff）。
