# 实施：手工 agent 命令识别

TDD：每一步先写用例、确认 Red，再实现。**没有测试的代码不合入**（`AGENTS.md`）。
验证只跑一次 `pnpm check:quick`（收尾）；红绿反馈用单文件
`cargo test <name>`（`src-tauri` 目录内），那不是门禁。

## 0. 前置阅读（动手前）

- `src-tauri/AGENTS.md`（Rust 红线：命令层极薄 / 平台代码 / 阻塞 IO）
- `.trellis/spec/backend/live-sessions-state.md` §11–§13（边沿 vs 电平、来源发言范围、两层身份）
- `.trellis/spec/backend/session-title-domain.md`（标题只拒绝不生成）

## 1. agent 域：命令 → agent 的纯判据

- [ ] `src-tauri/src/agent/manager.rs` 加 `AgentManager::resolve_command(&self, line: &str) -> Option<&str>`：
  - 取首个 token（按空白切分，跳过空串）；剥掉前导 `NAME=value` 形式的 env 赋值与 `sudo`/`env`
    前缀（**只剥一层**，不做 shell 解析）；
  - 去引号（`'claude'` / `"claude"`）；取 `Path::file_name`（绝对 / 相对路径都成）；Windows 上
    去掉 `.exe` / `.cmd` / `.bat` 后缀（**不 `#[cfg]`**：后缀表是字符串判据，红线 10 的反面例子）；
  - 与 `self.agents` 的 `config.command` 的 basename 逐字比较，命中返回 `config.id`；
  - 多个 agent 命令同名时取**先注册**的那条（`get_agents` 的既有顺序），并在注释里写明理由。
- [ ] 用例（`agent/manager.rs` 的 `#[cfg(test)]` 或 `agent/builtin/tests.rs` 就近放）：
  `resolves_a_bare_command`、`resolves_an_absolute_path`、`strips_env_assignments_and_sudo`、
  `ignores_arguments_after_the_command`、`rejects_unknown_commands`、
  `rejects_a_command_mentioned_mid_line`（`echo claude` 不命中）、
  `matches_custom_agents_by_their_own_command`。

## 2. live_sessions：端口 + 注入位

- [ ] `Registry` 加字段 `agent_commands: Arc<dyn AgentCommandResolver>`（默认 `Noop…`）+
  `with_agent_commands` builder（与 `with_history` 同形，注释说明「未注入 ⇒ 识别不发生」）。
- [ ] 用例：`a_registry_without_a_resolver_never_promotes_identity`（默认空实现下敲 `claude`
  仍是纯 shell，行文本仍是标题）。

## 3. live_sessions：身份升级（C2）

- [ ] `Registry::promote_agent_identity(&self, session_id: &str, agent_id: &str) -> bool`：
  - 未知会话 / `agent_id` 已 `Some` / `state.is_terminal()` ⇒ `false`，**零写入**；
  - 否则一次原子转移：写 `agent_id`、`observations.retain(|o| o.source != Source::Activity)`、
    `state = arbitrate(&observations, turn).unwrap_or(Unverified)`、`updated_at = now`；
  - 收尾走既有 `finish`（真变化才 `bump` + `persist_entry`）。
- [ ] `report_terminal_input` 改成「先 `resolve`（锁外）→ `promote` → 再按既有规则裁决标题」，
  并在文档注释里写清**顺序契约**（先升级身份，再裁决标题，否则无 hook 的 agent 永久留名 `claude`）。
- [ ] 用例（`registry.rs` 的 tests）：
  - `a_launch_command_promotes_the_row_and_does_not_name_it`（`agent_id` 变 `Some`、
    `title` 仍空、`title_source` 仍 `Placeholder`、`has_user_input` 已置位）；
  - `promotion_is_one_way`（第二次提交别的 agent 命令 ⇒ 零写入、版本号不涨）；
  - `promotion_drops_stale_activity_and_re_arbitrates`（先 `apply_activity` 造出 `Running`，
    再升级 ⇒ `state` 变成 `Unverified`，`version()` 增一次）；
  - `promotion_is_refused_for_agent_chat_and_terminal_rows`（chat 会话 / 已带 agent 的终端）；
  - `promotion_is_refused_for_a_terminal_state_row`；
  - `a_plain_shell_still_names_the_row_from_its_input`（差分夹具：同样文本、不同身份 ⇒ 两种结论）。

## 4. 状态证据腿静默（C3）

- [ ] `Registry::apply_activity` / `revoke_activity`：`entry.agent_id.is_some()` ⇒ 立即
  `return false`（在 `mutate` 闭包开头，注释指向 `live-sessions-state.md` §12）。
- [ ] `Registry::session_has_agent(&self, session_id: &str) -> bool`（锁内 `HashMap` 查一次，
  **不 clone `SessionEntry`**），供 watcher 每拍调用。
- [ ] `wiring/pty.rs::ForegroundEdge::tick(&mut self, enabled: bool, probe)`：`!enabled` ⇒
  `Unchanged` 且**不调用** `probe`；`ForegroundEdge::new` 去掉 `enabled` 字段（判据改为每拍传入，
  因为身份可在运行期变化）。
- [ ] `terminal/services.rs::spawn_watcher_thread`：每拍
  `let plain = live_plain_shell && !registry.session_has_agent(&watch_id);`
  传给 `tick`（`live_plain_shell` 是既有的静态值，保留作「这条会话本来就不是纯 shell」的短路）。
- [ ] 用例：
  - `wiring/pty.rs`：`an_agent_terminal_ignores_byte_activity` 的姊妹用例
    `a_row_promoted_to_an_agent_ignores_byte_activity`（升级后连续 `apply_activity` ⇒
    状态与版本号都不变）；
  - `a_promoted_row_never_probes_the_foreground`（`enabled=false` ⇒ 探测闭包零调用；
    变异：把 `enabled` 判据摘掉 ⇒ 该用例必须红）；
  - `a_level_answer_is_applied_only_when_it_changes` 等既有 4 条保持绿（签名改动要同步）。

## 5. 组合根接线

- [ ] `app_state.rs::assemble`：把 `agent_manager_with_overrides(&storage_manager)` 提到
  `live_sessions` 之前，`let agent_manager = Arc::new(Mutex::new(...));`
  - 字段类型 `pub agent_manager: Mutex<AgentManager>` → `Arc<Mutex<AgentManager>>`
    （`.lock()` 调用点靠 deref 全部不变；`agent::boot::load_custom_agents(config, &state.agent_manager)`
    靠 deref coercion 不变）；
  - `Registry::new(store).with_history(..).with_agent_commands(Arc::new(AgentManagerResolver::new(Arc::clone(&agent_manager))))`。
- [ ] `AgentManagerResolver` 放在**组合根**（`app/live_session_agents.rs`，与 `app/member_sessions.rs`
  并列），实现 `live_sessions::AgentCommandResolver`；`resolve` 只做 `lock()` + 转调 `resolve_command`，
  锁中毒时记 warn 并返回 `None`（不 panic：识别失败只是回到今天的行为）。
  端口适配器**不**住 `agent/manager.rs`：那会让域核心承担接线职责（判据与接线混在一处）。
- [ ] 用例：`app_state` / boot 层加一条「装配后的 registry 有真 resolver」的断言
  （形态同 `app/boot.rs` 里既有的组合根断言：`concat!("…", "…")` 那种只证「接线存在」的写法）。

## 6. 持久化与恢复

- [ ] 用例（`cursor.rs` / `boot.rs`）：升级后的条目 `ResumeCursor::from_entry` 带出非空
  `agent_id` + 正确 `agent_kind`；`into_entry` 回来仍是 `Some(agent_id)`；
  `live_session_resume_command` 在升级后能拿到命令（有 `native_session_id` 时）。
- [ ] 确认 `with_creation_fields_of` **不**冻结 `agent_id` / `agent_kind`（它只冻结
  `model` / `runtime_mode` / `started_at`）—— 若是，补一条注释钉住，别让将来的人顺手加进去。

## 7. 文档

- [ ] `.trellis/spec/backend/live-sessions-state.md` 新增 §14「身份是行可以学会的事实」：
  一次性升级、锁序契约、两条证据腿的动态静默、`state` 不变量的第三个执行点、粘性取舍。
- [ ] `.trellis/spec/backend/session-title-domain.md`：补一句「启动 agent 的那一行不命名，
  因为它不是这次会话的主题」。
- [ ] `.trellis/spec/frontend/session-naming.md`：确认无需改（前端只渲染快照），若其中描述了
  「纯 shell 输入行即标题」的绝对说法，补上例外。

## 8. 验收与回归

- [ ] `cd src-tauri && cargo test live_sessions` / `cargo test agent::manager`（红绿反馈用）
- [ ] `cd src-tauri && cargo test`（收尾前全量，Rust 单测不在 `check:quick` 覆盖面内）
- [ ] `pnpm check:quick`（一次，收尾）
- [ ] 真机手工验证（PRD 验收标准 7 条，重点是「敲 `claude` → 图标变 → 不叫 claude →
      空闲 30s 不显示运行中 → 重启后仍能 resume」）

## 回滚点

| 步骤 | 回滚方式 |
| --- | --- |
| §1 / §2（判据 + 端口） | 纯新增，单独可留：端口未注入时行为与今天逐字相同 |
| §3（身份升级） | 撤 `report_terminal_input` 的 `resolve`/`promote` 两行即回到今天；`promote_*` 无其他调用点 |
| §4（证据腿静默） | 必须与 §3 **同批**上线：只上 §3 不上 §4 = 复现「答完一轮仍显示运行中」 |
| §5（接线） | 撤 `with_agent_commands` 一行 ⇒ 回到「不识别」 |
