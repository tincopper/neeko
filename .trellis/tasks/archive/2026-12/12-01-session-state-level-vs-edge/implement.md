# 实施计划：电平 vs 边沿

> 依赖 `design.md`。三步互相独立，任一步都能单独回滚（见文末回滚表）。
> **顺序不可交换**：S1 是不变量，先有它，S2/S3 才有可测的判据。

## 前置检查

- [ ] `cargo test --lib live_sessions` 绿（基线）
- [ ] 确认 `LiveTerminal::is_plain_shell()` 可用（`wiring/pty.rs`，已有）
- [ ] 确认 `Registry::version()` 可作为「零写入」的断言面（长轮询已在用）

## S1 幂等不变量：重复的相同结论不翻轮（`registry.rs::apply_transition`）

- [ ] 先写用例并确认 **Red**：
  - `a_repeated_identical_claim_does_not_advance_the_turn`（连发 5 次同来源同状态 ⇒ `turn` 只 +1）
  - `a_finished_claim_survives_a_repeated_started_claim`（hook `TurnFinished` 后同来源连发
    `TurnStarted` ⇒ 仍 `Ready`）—— **这是 D1 的最小复现，今天必红**
  - `a_repeated_claim_still_refreshes_the_timestamp`（`at` 更新）
  - `a_changed_claim_does_advance_the_turn`（`TurnStarted` → `TurnFinished` → `TurnStarted`
    ⇒ `turn` 增 2；幂等不能吞掉真实转变）
- [ ] 实现：在 `turn_after` 之前算 `same_claim`（同轮 + 同来源 + 同状态）
- [ ] 确认 `evidence_state_of` 的噪声判据仍在 `same_claim` **之前**（否则噪声被算成同结论）

**验证**：`cargo test --lib live_sessions::registry` 全绿；`state_always_equals_the_arbitrated_result`
（既有不变量用例）仍绿。

## S2 探测边沿化（`terminal/services.rs`）

- [ ] 用例（`wiring::pty::tests`，用可注入的探针替身）：
  - `a_level_answer_is_applied_only_when_it_changes`：连跑 5 tick 同答案 ⇒ `version()` 只增 1
- [ ] 实现：`registry.apply` 挪进 `if probe != last_foreground` 块
- [ ] 确认 `last_foreground` 同时承担「去重」与「日志」两个用途（不新增字段）

**验证**：`cargo test --lib live_sessions::wiring::pty` 全绿。

## S3 作用域门控：只纯 shell（`terminal/services.rs`）

- [ ] 用例：
  - `an_agent_terminal_never_probes_the_foreground`（agent 登记 ⇒ 探针**零调用**）
  - `a_plain_shell_hosting_an_agent_cli_lets_the_hook_win`（探测 `Running` rank 3 + hook
    `TurnFinished` rank 4 ⇒ `Ready`；再翻边沿 ⇒ `Running`）
- [ ] 实现：`is_plain_shell()` 作为 `spawn_watcher_thread` 的新参数；tick 内据此决定是否探测
- [ ] 判据是「不调用」，不是「调用了但忽略」

**验证**：`cargo test --lib live_sessions` + `cargo test --lib terminal` 全绿。

## S4 真机验证（已完成，2026-12-01）

逐条对照 PRD R4：

- [x] agent 终端答完一轮 ⇒ `ready`（日志里该会话**不应出现** `foreground=` 行）
- [x] 纯 shell 空闲 ⇒ `ready`
- [x] 纯 shell `sleep 30` ⇒ `running` 全程
- [x] 纯 shell 里手动 `pi`，答完 ⇒ `ready`；退出 `pi` 后跑 `sleep` ⇒ `running`
- [x] 日志：`foreground=` 只在答案变化时出现，纯 shell 会话才有
- [x] agent 会话答完 ⇒ `ready`；恢复后闲置 ⇒ `unverified`（用户 2026-12-01 确认）

**这是本任务唯一的真机判据** —— 前序任务的两次回归都通过了全量测试却坏在真机上。

## S5 字节活动只对纯 shell 生效（D3）

- [ ] 用例（先红）：
  - `an_agent_terminal_ignores_byte_activity`（agent 登记 + 连续 `observe` ⇒ `version()` 不增长、状态仍 `Unverified`）
  - `a_plain_shell_still_infers_from_bytes`（纯 shell 的既有行为逐字不变）
- [x] `OutputActivity::new(channel, bytes_carry_evidence)`；`poll` 的字节推断整段受它控制
- [x] `observe()` **不改**（还要喂 CLI 状态扫描器）
- [x] 两个构造点都传 `is_plain_shell()`：`terminal/services.rs`、`terminal/remote.rs`

**验证**：`cargo test --lib live_sessions` + `cargo test --lib terminal`。

## S6 pi 模板补开工腿（D4，必须与 S5 同批）

- [x] `agent_start` 补发 `turn_started`（handler 已存在，只加一行 post）
- [x] 用例：`pi_template_reports_the_turn_start_leg`（断言 handler 体，不被花名册那条满足）
- [x] 确认 install 的内容哈希会触发重装（`shim/ownership.rs` 的 `v{version}+{fnv1a(template)}`）

- [x] **追加（实施时发现）**：OMP 变体也没有开工腿 —— S5 关掉字节推断后它会整轮显示未知。
      同一批补 `agent_start` + `omp_template_reports_the_turn_start_leg`
      （变异验证：注释掉那行 ⇒ 红）

**验证**：`cargo test --lib agent::hooks`（179 通过）。

## S7 收尾

- [ ] spec `.trellis/spec/backend/live-sessions-state.md` 新增一节
      「生产者契约：边沿 vs 电平」，含：
  - 两类来源的表格（能否翻轮）
  - D1 的机制（电平每 tick 翻轮 ⇒ `record` 的 `retain` 抹掉高 rank 结论）
  - herdr 的对照（单一权威槽 + 进程退出清槽；它没有采样型来源所以不暴露此问题）
  - `turn` 在纯 shell 里会按命令边界增长的语义漂移（已知、不修、写下来）
- [ ] 在「Tests Required」补四条新用例名
- [ ] 更新 `11-30-shell-status-foreground` 归档任务的 implement.md：标注它漏了 R4 门控
      （归档目录可改，它是记录不是代码）
- [ ] **不主动提交**（用户要求）

## 回滚点

| 步 | 回滚方式 | 回滚后行为 |
| --- | --- | --- |
| S1 | 删 `same_claim`，恢复无条件 `turn_after` | 重复电平重新翻轮（D1 复发） |
| S2 | `apply` 挪回块外 | 每 tick 写注册表（D1 复发） |
| S3 | 传恒 `true` | agent 终端重新被探测（D2 复发） |

三步互不依赖，故障表现也不同：

- S3 缺失 ⇒ **恒 running**（D2）
- S1/S2 缺失 ⇒ **答完不 ready**（D1）

## 验收命令

```bash
cargo test --lib live_sessions          # 幂等 + 仲裁 + 探测
cargo test --lib terminal               # watcher 接线
cargo clippy --all-targets -- -D warnings
pnpm check:quick                        # 收尾一次（含全部静态判据）
```

真机：`pnpm tauri dev` + 上面 S4 五条。
