# Live Sessions 状态：证据与仲裁

> `src-tauri/src/live_sessions/` 的状态来源模型。任务源：`11-30-session-state-evidence`
> （2026-11-30）。本文只讲**状态从哪来、谁说得算**；持久化投影与写穿策略见
> [persistence-and-cache.md](./persistence-and-cache.md) §4b。

---

## 场景：会话状态是「证据 + 仲裁」，不是「状态机 + 阈值」

### 1. Scope / Trigger

- **Trigger**：三条真机反馈指向同一个病根 ——
  ① 任务结束后绿点一直亮着（Codex 完成后仍周期性重绘，静默永远攒不到阈值）；
  ② 思考 1.5 秒就被判「完成」，agent 继续输出又跳回「运行中」；
  ③ 有 hook 的会话仍可能被字节推断改写，而且权威门一旦置位**永不复位**（hook 中途失效即冻结）。
- **Scope**：`live_sessions/{evidence,registry,state,entry}.rs`、`wiring/{pty,hooks,chat}.rs`、
  前端 `shared/types/liveSessions.ts` / `shared/components/SessionStatusIcon.tsx` /
  `features/work-items/components/WorkItemRunRow.tsx`。

### 2. Signatures

```rust
// evidence.rs —— 唯一的判定模块（纯函数 + 无 IO）
pub enum Source { Activity, Screen, Cli, Hook, Process }   // 顺序即 rank 1..=5
pub struct Observation { state: SessionState, source: Source, turn: u32, at: i64 }

pub fn arbitrate(observations: &[Observation], turn: u32) -> Option<SessionState>;
pub fn record(observations: &mut Vec<Observation>, observation: Observation);
pub fn state_of(signal: Signal) -> Option<SessionState>;      // 信号"声称"什么
pub fn source_of(signal: Signal, declared: Source) -> Source; // 硬事实按信号定来源
pub fn starts_turn(signal: Signal) -> bool;                   // 只有 TurnStarted
pub fn turn_after(current: u32, source: Source, starts: bool) -> u32;

// registry.rs —— 唯一写者
pub fn apply(&self, session_id: &str, signal: Signal) -> bool;          // Cli 来源
pub fn apply_activity(&self, session_id: &str) -> bool;                 // Activity，**无 signal 参数**
pub fn revoke_activity(&self, session_id: &str) -> bool;                // 撤诉 → 可能回到 Unverified
pub fn report_authoritative(&self, session_id, title, signal) -> bool;  // Hook 来源
```

`SessionEntry` 持 `turn: u32` 与 `observations: Vec<Observation>`（每来源每轮至多一条）。

### 3. Contracts

1. **`state` 恒等于 `arbitrate(observations, turn)`**（`unwrap_or(Unverified)`）。
   这是本域**唯一**的全局不变量，比任何单点规则都重要：任何"改了观察却不重新仲裁"的
   路径都会让状态停在旧结论上，而那种缺陷没有编译错误、也没有单点用例能抓到
   （见下方 §9 的事故）。护栏：`state_always_equals_the_arbitrated_result`
   （跑一串混合操作，每步之后比对）。
2. **`state` 只有一个写者**：`registry::apply_transition`。它做两件事 ——
   记一条观察，然后问 `arbitrate`。任何绕过它写 `entry.state` 的代码都是第二个真相源。
   另有两处**必须同步仲裁**的例外（它们不是第二个写者，而是同一个不变量的另外两个执行点）：
   `mark_entry_user_activity`（清空观察 ⇒ 立即重新仲裁）与 `revoke_activity`
   （删 Activity 观察 ⇒ 重新仲裁，**即使没有观察可删**）。
3. **观察带轮次**。旧轮次的观察在翻轮时**立即作废**（`record` 里 `retain(turn >= new)`）。
   这条是「不需要权威门」的全部理由：hook 写 `turn = N`，下一轮 `N+1` 开始后它自动退场，
   推断重新获得发言权 —— 不需要门，也不需要复位。
4. **规则顺序承重**：`arbitrate` = **终态吸收（跨轮）→ 当前轮过滤 → rank/at**。
   把终态吸收放到轮次过滤之后，上一轮的 `Stopped` 会被本轮的任意输出翻供。
5. **只有 rank ≥ `Screen` 的来源能翻轮**。输出活动持续不断，若它也能翻轮，每翻一次就把
   hook / Cli 的真事实冲掉。`TurnFinished` 不翻轮（它属于当前轮）。
6. **硬事实按信号定来源**（`source_of`）：`Exited` / `Closed` → `Process`，`Failed` → `Hook`。
   于是调用点**不可能**把"进程退出"说成推断，也不可能把"失败"说成推断。
7. **没有时间判定进仲裁**。`at` 只用于同 rank 内"谁更新"。什么时候撤诉由生产者决定
   （`wiring::pty` 的 `RUNNING_WINDOW`），不在 `arbitrate` 里。
   `RUNNING_WINDOW = 2s` 的语义是「**一条活动证据最多还能支撑多久的「在动」声明**」，
   不是「多久算完成」。所以它不是安全阈值而是**体感参数**：调大只会更久地谎称在跑，
   调小只会更早承认不知道。别为了"保守"把它调成十秒级 —— 拿十秒前的证据声称「运行中」
   与"从静默推出完成"是同一类错误（2026-11-30 用户实测追问点）。
8. **输出推断在类型上就说不出"完成"**：`apply_activity` 没有 `Signal` 参数。
   想让它判完成必须先改签名 —— 这不是注释约定，是调不出来。
9. **用户输入是轮次边界（仅纯 shell），不是一条 `Running` 观察**。`report_user_input` / 纯 shell 的
   `report_terminal_input` 只做 `turn += 1` + 清空观察。**agent 终端例外**：轮次边界来自
   hook `turn_started` / CLI 自报，终端 Enter（回合中途排队消息 / 弹窗确认 / 空回车）只置
   `has_user_input` 可见性，不翻轮、不清观察、不改 `state`（任务 `12-25-claude-session-sidebar-status`）。
   理由见 §4 的反例。
10. **注册不预设状态**。`SessionEntry::new` / `wiring::pty::register_terminal` 都从
   `Unverified` 开始 —— "进程活着"不等于"在干活"。
11. **生产者契约：只有边沿能推进轮次**。电平（「现在是什么」）必须先做边沿检测才能喂
    `apply`；`apply_transition` 另有一层幂等兜底（同来源 + 同轮 + 同结论 ⇒ 只刷新 `at`）。
    作用域判据（如「只纯 shell」）必须是**不调用**，不能是「调用了但忽略」。详见 §11。

### 4. Validation & Error Matrix

| 场景 | 期望 | 风险 |
| --- | --- | --- |
| 本轮无任何观察 | `Unverified` | 拿 `entry.state` 兜底 ⇒ 状态冻结在旧结论（已修） |
| hook 说完成，随后有输出 | 仍 `Ready`（rank 5 > 1） | 若输出 rank 更高 ⇒ 绿点永不灭 |
| 下一轮 `TurnStarted` 后输出 | 推断胜出 | 若旧观察不作废 ⇒ 需要权威门 |
| 进程退出后任何迟到信号 | 状态不变、观察数不增 | 终态吸收若在轮次过滤之后 ⇒ 被翻供 |
| 纯 PTY 安静超过 `RUNNING_WINDOW`（2s） | 撤诉 → `Unverified` | 若"判完成" ⇒ 思考 3 秒被判做完；窗口过大 ⇒ 证据早已陈旧仍在声称在跑 |
| 纯 shell 刚打开、还没输出 | `Unverified` | 若预设 `Running` ⇒ 开个空 shell 就是"在干活" |
| 纯 shell 用户按 Enter | 翻轮、清观察，状态等新证据 | 若记一条 `Running`（rank 高于 Activity）⇒ 纯 PTY 永久卡在运行中 |
| agent 终端回合中途按 Enter | 只置 `has_user_input`，状态 / 轮次 / 观察不变 | 若翻轮清观察 ⇒ 本轮唯一的 `Running` 退场，绿点消失 |
| 无待审批时的 `ApprovalResolved` | 噪声，不记观察 | 若记 ⇒ 空闲会话被推成 `Running` |

### 5. Good/Base/Bad Cases

- **Good**：有 hook 的 agent 会话 —— `turn_started`(rank 5) 与 TUI 重绘(rank 1) 同轮，
  仲裁恒取 hook；用户提交后翻轮，两者一起退场。
- **Base**：纯 shell —— 输出 ⇒ `Running`，安静 10s ⇒ 撤诉 ⇒ `Unverified`（不是「就绪」）。
- **Bad**：给用户输入一条 `Source::User`（rank 4）的 `Running` 观察。纯 PTY 没有更高 rank 的
  来源，**没有任何东西能推翻它** ⇒ 没装 hook 的会话永久显示"运行中"。
  （S3 实施时踩过：`User` 已从 `Source` 删除。）

### 6. Tests Required

- `evidence::tests`：rank 顺序、同 rank 取更新、跨轮终态吸收、`record` 的替换与作废、
  列表有界（≤ 来源数）、`state_of` 全信号、`source_of` 硬事实、`turn_after` 只有强来源翻轮。
- `registry::tests`：`the_one_way_gate_is_replaced_by_rank_not_by_a_boolean`（并断言推断
  **照样留痕**，只是输掉）、`authoritative_completion_ignores_output_until_user_input`、
  `the_turn_advances_only_on_a_strong_turn_started`、
  `a_stray_approval_receipt_does_not_wake_an_idle_session`；以及边沿 vs 电平的四条
  （§11）：`a_repeated_identical_claim_does_not_advance_the_turn`、
  `a_finished_claim_survives_a_repeated_started_claim`（D1 的最小复现）、
  `a_repeated_claim_still_refreshes_the_timestamp`、`a_changed_claim_does_advance_the_turn`。
- `wiring::pty::tests`：`output_activity_only_ever_claims_running`（含窗口量级断言：秒级而非十秒级）、
  `activity_withdraws_to_unverified_when_the_output_stops`（有输出 → 安静 ⇒ 未知）、
  `activity_flows_from_unverified_to_running`、`cli_reported_state_wins_over_byte_silence_inference`；
  以及边沿 vs 电平的三条（§11）：
  `a_level_answer_is_applied_only_when_it_changes`（同答案 5 拍 ⇒ `version()` 只 +1，
  且重复拍返回 `Unchanged`）、`an_agent_terminal_never_probes_the_foreground`（探测零调用）、
  `a_plain_shell_hosting_an_agent_cli_lets_the_hook_win`；
  以及字节活动的发言范围三条（§12）：`an_agent_terminal_ignores_byte_activity`
  （agent 登记 + 连续闪烁 ⇒ `version()` 不增长、状态仍 `Unverified`，且 hook 的 `Ready`
  不被后续重绘推翻）、`a_plain_shell_still_infers_from_bytes`（差分夹具：同样字节，
  纯 shell ⇒ `Running`、agent ⇒ 零写入）、`an_agent_without_a_channel_stays_unverified`。
- `cursor::tests::unverified_never_survives_a_restart`（投影有损但有界）。
- `platform::foreground::unix::tests`（真实 fork 会话首领三档）+ `foreground_probe_maps_to_signals_without_inventing_an_answer`
  + `a_foreground_idle_verdict_beats_the_silence_window` + `an_unavailable_probe_leaves_the_silence_window_in_charge`
  （纯 shell 的前台进程组来源，见 §10）。
- `agent::hooks::templates::tests::pi_template_reports_the_turn_start_leg`（`agent_start`
  必须上报 `turn_started`，判据落在 handler 体内 —— 见 §12）。
- 前端：`SessionStatusIcon.test`（6 态两两可区分 + `unverified` 带出路 `title`）、
  `runStatus.test`（`unverified` 与 `unknown` 不混用）、`SessionList.test`（`unverified` **可见**）。

### 7. Wrong vs Correct

#### Wrong

```rust
// ① 把"没有证据"当成证据
let signal = if quiet >= IDLE_AFTER { Signal::TurnFinished } else { Signal::TurnStarted };

// ② 单向门：置位后永不复位，hook 失效即永久冻结
if from_activity && entry.awaiting_user_activity { return (false, false); }

// ③ 拿旧结论兜底
let next = arbitrate(&entry.observations, entry.turn).unwrap_or(entry.state);

// ④ 进程活着 ⇒ 在干活
SessionEntry::new(..).with_state(SessionState::Running)
```

#### Correct

```rust
// ① 输出只会说"在动"；到期就撤诉
if quiet >= RUNNING_WINDOW { registry.revoke_activity(id) } else { registry.apply_activity(id) }

// ② 轮次坐标回答"那条事实还作数吗"，不需要门
entry.turn = turn_after(entry.turn, source, starts_turn(signal));
record(&mut entry.observations, observation);   // 旧轮次在这里被裁掉

// ③ 没有观察 = 不知道
let next = arbitrate(&entry.observations, entry.turn).unwrap_or(SessionState::Unverified);

// ④ 登记不预设状态
SessionEntry::new(..)   // state = Unverified
```

### 8. 与前端的分工

前端**只渲染** `state`，不得推断（词表见 `src/shared/types/liveSessions.ts`）。
`unverified` 在前端有三处必须显式处理，它们都是**有意的编译失败点**（新增状态时先红后绿）：

| 位置 | 为什么 |
| --- | --- |
| `SessionStatusIcon.tsx` `STATUS_VISUAL: Record<SessionState, …>` | 缺一档就不给画 |
| `WorkItemRunRow.tsx` `RUN_STATE_CLASS` / `RUN_STATE_LABEL` / `RUN_STATE_TITLE` | `RunDisplayState` 并集含 `SessionState` |
| `live_sessions/cursor.rs` `From<SessionState> for SessionStatus` | 落库投影缺一档 |

**`unverified` ≠ `unknown`**：前者是"会话活着，但这一轮没证据"（出路：装 hooks），
后者是"查过了，执行域里没有这条"（出路：找会话）。混用等于对用户说假话。

**「画不画」归投影，「画成什么」归映射表**（`SessionStatusIcon` 是唯一映射表）：

| 投影 | 省略 | 理由 |
| --- | --- | --- |
| 侧栏会话行（`SessionListRow`） | `ready` / `stopped` | 窄行省空间；`unverified` **可见** —— 那是唯一能放「装 hooks 可改善」这条出路的地方 |
| tab 前导点（`TabItemLeading`） | `unverified`（2026-12 用户实测反馈） | tab 上的点只回答「哪个 tab 需要我」：运行中 / 等审批 / 失败能回答，而「还没收到上报」对这个问题零信息，且会落在**每个**刚打开、未装 hooks 的 tab 上（一排灰虚环 = 噪声） |

隐藏不等于编造：省略时**不画任何点**，不是画一个灰点（未注册会话同理，见
`SessionStatusIcon` 的 `status` 契约）。

### 9. 事故：「任务跑完还是一直显示运行中」（2026-11-30 真机）

S4+S5 交付后**全量 3533 条测试全绿**，真机上手第一件事就是坏的那个 —— 纯 shell 打完
一条命令，状态永久停在「运行中」，10 秒窗口到了也不撤诉。

**根因是两个各自"看起来对"的实现叠在一起**：

| 环节 | 单独看 | 合起来 |
| --- | --- | --- |
| `mark_entry_user_activity` 翻轮 + `observations.clear()` | 观察作废是对的 | **没有重新仲裁** ⇒ `state` 停在上一轮的 `Running` |
| `revoke_activity` 在"没有 Activity 观察可删"时提前返回 | 幂等、省一次仲裁 | 于是那个陈旧状态**永远修不回来** |

用户每敲一条命令就触发一次（`report_live_session_activity` 挂在 `sendInput` 上），
而撤诉只能"删掉本轮 Activity 观察"，本轮早就空了 —— 两条路都堵死。

**为什么单点用例没抓到**：它们各自断言"翻轮后观察为空"与"撤诉后状态正确"，
没有一个断言**两者之间的关系**。缺的不是覆盖率，是一条全局不变量。

**修法与钉子**：

1. `mark_entry_user_activity` 清空观察后立即重新仲裁（并据此算 `changed` ——
   运行中 → 未知是一次真实的可见变化）；
2. `revoke_activity` 删完观察**无条件**重新仲裁，不提前返回；
3. 新增 `state_always_equals_the_arbitrated_result`：跑一串混合操作（输出 / 用户提交 /
   hook / 撤诉），**每一步之后**比对 `state` 与 `arbitrate(observations, turn)`。
   已做变异验证：还原任一处修复，该用例在第 2 步即红。

**教训（写进本文件而不是只写在任务里）**：当一个域只有一个"派生状态"时，
要钉的是「派生值 ≡ 源的函数」这条不变量，而不是每个入口各自的行为。

### 10. 纯 shell 的来源：前台进程组（2026-11-30，任务 `11-30-shell-status-foreground`）

纯 shell 没有 hook、没有 OSC 7501，也读不出 prompt（要 VT 屏幕模型，明确不做）。
改造前它只剩一条路：2s 静默窗口 ⇒ 撤诉 ⇒ `Unverified`。三个后果都是结构性的：

| 后果 | 说明 |
| --- | --- |
| 命令结束后最多 2 秒仍「运行中」 | 窗口是"证据能有多旧"，不是"完成了没有" |
| 长静默命令（`sleep 30`）显示「未知」 | 我们真的不知道 |
| **`ready` 对纯 shell 不可达** | 只有来源能宣告空闲 |

**解法：问 OS，而不是猜。** 我们是 PTY master，`tcgetpgrp(master_fd)` 返回前台进程组：

```
fg_pgrp == shell_pid  ⇒ 前台是 shell 自己 ⇒ 没有命令在跑 ⇒ Ready   (Source::Cli, rank 3)
fg_pgrp != shell_pid  ⇒ 前台是别的进程组 ⇒ 命令在跑     ⇒ Running (Source::Cli, rank 3)
问不到（None）        ⇒ 不发信号，退回静默窗口
```

实测（真实 pty，连续采样）：空闲 `=child`；`sleep` 开始 **70ms 内** 变为 `≠child`；
`sleep` 结束**那一刻**变回 `=child`。

#### 为什么它优于 OSC 133 注入

| | 前台进程组 | OSC 133 注入 |
| --- | --- | --- |
| 覆盖 shell | **全部**（含 bash 3.2 / nushell） | zsh / bash 4.4+ / fish |
| 改用户环境 | **否** | 是（`ZDOTDIR` / `--rcfile` shim） |
| P0 风险（终端搞坏） | **无** | 有 |
| exit code | 不行 | 能 |

exit code **不是状态**（`false` / `grep` 无匹配返回非零是命令结果），所以 133 降为
后续可选增量，且即使做也不参与 `SessionState`。

#### 与静默窗口的关系：靠 rank 分流，不需要开关

| 判据 | 说什么 | 来源 | 何时可用 |
| --- | --- | --- | --- |
| 前台进程组 | 命令在跑 / 不在跑 | `Cli`(3) | Unix 且查询成功 |
| 静默窗口 | 刚刚有输出 / 证据过期 | `Activity`(1) | 所有 PTY |

前台判据给 `Ready`(rank 3) 时窗口的 `Running`(rank 1) 赢不了；前台不可用时窗口是唯一来源 ——
**行为逐字等于接入之前**。这就是"不可用即退回"的机制形式，`foreground_signal(None) => None`
是它的承重一行（把"问不到"折叠成"空闲/在跑"就是本域两个历史 bug 的同一形状）。

#### 落点与边界

| 项 | 位置 / 结论 |
| --- | --- |
| 平台实现 | `platform/foreground/{unix,default}.rs`（红线 10）：Unix `tcgetpgrp`，其余恒 `None`。探测目标是不透明值 `ProbeTarget`（Unix = master fd + shell pid；其余平台给出同签名的空类型且构造恒 `None`）—— fd 不进入 `terminal/services.rs`，那里的调用点零 `#[cfg]` |
| 采样 | 复用 watcher 的 100ms tick，**不新开线程**；一次系统调用、无分配 |
| 信号映射 | `wiring::pty::foreground_signal(Option<bool>) -> Option<Signal>` |
| 作用范围 | 只 Local、只纯 shell（`agent_id = None`）；WSL/SSH 明确不接 |
| `cmd &` 后台 | 前台仍是 shell ⇒ `Ready`。**正确**语义 |
| 管道 / 子 shell | 前台是别的进程组 ⇒ `Running`。正确 |
| 短命令漏判 | 100ms tick 之间的 `ls` 可能整段跳过 ⇒ 停在 `Ready`，**不比今天差** |

#### 与 herdr 的对照

`herdr` 的主判据正是前台进程组（`foreground_process_group_id` / `tcgetpgrp`），
屏幕 TOML manifest 是次判据；它的 OSC 133 只喂 `ghostty-vt` 做**单元格语义标记**，
不参与状态判定。它对纯 shell 返回 `Unknown`（不假装知道）；我们把纯 shell 推到
`Ready` / `Running` —— Neeko 的纯 shell 会话是用户在用的东西，不是"未知程序"。

#### 用例

- `platform::foreground::unix::tests`：真实 fork 会话首领（`setsid` + `TIOCSCTTY`）三档
  （shell 在前台 / 别的进程组在前台 / 无效 fd ⇒ `None`）。用 fork 而非直接 `tcsetpgrp`：
  后者在测试进程里被 EPERM 拒绝，只会测出 `None`，测不到语义。
- `wiring::pty::tests`：`foreground_probe_maps_to_signals_without_inventing_an_answer`（三档）、
  `a_foreground_idle_verdict_beats_the_silence_window`（rank 分流）、
  `an_unavailable_probe_leaves_the_silence_window_in_charge`（退回）。

### 11. 生产者契约：边沿 vs 电平（2026-12，任务 `12-01-session-state-level-vs-edge`）

#### 模型里一条没写下来的契约

`arbitrate` 与轮次机制假设**所有来源发的是边沿事件**（「刚刚开始了」「刚刚结束了」）。
前台进程组探测发的是**电平**（「现在前台是谁」）。把电平喂进边沿接口，它就成了轮次的
唯一驱动者 —— 这是 2026-11-30 真机反馈「agent 答完一轮仍显示运行中」的根因。

| 来源类型 | 语义 | 能否推进轮次 | 例子 |
| --- | --- | --- | --- |
| 边沿 | 发生了一次转变 | **能**（rank ≥ `Screen` 时） | hook `turn_started` / `turn_completed`、OSC 7501、用户提交输入 |
| 电平 | 某一时刻的持续状态 | **不能**（只在答案变化的那一拍等价于边沿） | 前台进程组、屏幕推断（未实现）、静默窗口 |

#### D1 的机制（为什么「补一个 if」不够）

```
tick(100ms) → probe 电平 → registry.apply(TurnStarted)
            → turn_after(turn, Cli, true)   // Cli.rank()=3 ≥ Screen.rank()=2 ⇒ turn += 1
            → record: observations.retain(|o| o.turn >= new)   // 上一轮的观察全丢
```

于是 hook 刚写下的 `{Ready, Hook, turn=N}` 在 ≤100ms 后被 `{Running, Cli, turn=N+1}` 冲掉。
**rank 4 > 3 只在同一轮内成立** —— 跨轮比较根本不发生。`turn_after` 的注释早就点明了
这个失效模式（当时针对的是 `Activity`），同一个形状换了个来源重新引入了一遍。

#### 两层防线（都要，缺一不可）

| 层 | 位置 | 负责什么 |
| --- | --- | --- |
| 语义：边沿检测 | `wiring::pty::ForegroundEdge`（watcher 每拍调用一次 `tick`） | 答案相同（含连续 `None`）⇒ `ForegroundReading::Unchanged` ⇒ **零注册表写入、零日志** |
| 防御：幂等不变量 | `registry::apply_transition` 的 `repeated` 判定 | 同一来源在本轮已持有**相同结论** ⇒ 只刷新 `at`，不 `turn += 1`、不新增观察 |

**为什么幂等是承重的**：只做边沿检测是调用方纪律，下一个采样型来源（屏幕推断、将来的
OSC 探针）会再犯一次，而且这次连日志都看不出来（`turn` 不上 wire、不落库）。
`repeated` 把「不要重复发信号」从纪律升级成模型不变量。

**为什么只做幂等不够**：它拦不住 agent 终端被探测（见「作用域」），也拦不住 10 次/秒的
锁 + `bump` + emit（虽然不再翻轮）。

**顺序约束**：`evidence_state_of` 的噪声判据（无待审批时的 `ApprovalResolved` 返回 `None`）
必须在 `repeated` 判定**之前** —— 否则一条噪声会被当成「同结论」而刷新 `at`。

#### 作用域：判据是「不调用」

前台探测只对 `agent_id = None` 的终端生效（`LiveTerminal::is_plain_shell()` 经
`spawn_watcher_thread` 的 `plain_shell` 参数进入）。agent 终端有 hook / CLI 自报，
**终端形态完全不参与判定**。

判据是**不调用**而不是「调用了但忽略」：后者会让 agent 终端继续付 10 次/秒的系统调用。
实现形式是 `foreground_target: Option<(fd, pid)>`（非纯 shell ⇒ `None`）+
`ForegroundEdge::tick(enabled, probe)`（`false` ⇒ 直接返回 `Unchanged`，探测函数一次都不执行）。

> `enabled` 从构造期字段改成了**每拍入参**（任务 `12-03`）：身份可以在运行期被这一行自己
> 学会一次（§14），构造那一刻的快照会永远说「这是纯 shell」。现在的判据是每拍算的
> `is_plain_shell() && !registry.session_has_agent(id)`。

上一版（`11-30-shell-status-foreground`）PRD 写了「只对纯 shell 生效」，实现里
`is_plain_shell` 一次都没出现 —— 于是 agent 终端（CLI 永远占着前台）被钉在 `Running`。
**PRD 里的作用域句子必须在实现里有一条对应的门，否则它不存在。**

#### 权威如何失效：翻轮，不是时间窗口

| 维度 | Neeko | herdr |
| --- | --- | --- |
| 权威表示 | rank 列表，每来源每轮一条 `Observation` | **单一槽** `hook_authority: Option<HookAuthority>` |
| 旧结论如何失效 | **翻轮**（纯 shell 用户输入 / 强来源 `TurnStarted`） | `reported_at` 新鲜度 + 会话身份 + **进程退出清槽** |
| 前台进程组 | 一个来源（`Cli`, rank 3） | 只用来识别前台是哪个 agent，状态仍交给该 agent 的 hook |
| 纯 shell | 推到 `Ready` / `Running` | `Unknown` |

herdr **没有采样型来源**（屏幕规则是「一次检测一次结论」，不参与轮次），所以它的模型
天然不暴露 D1。我们加了采样型来源，就必须把生产者契约补上。

**纯 shell 里手动起 agent CLI 的权威失效**：依赖「探测的边沿翻轮」—— `pi` 退出后跑
`sleep` ⇒ 前台从 shell 变成别的进程组 ⇒ `TurnStarted`（`Cli`, rank 3）⇒ 翻轮 ⇒
上一轮 hook 的 `Ready` 随旧轮次作废 ⇒ `Running`。若将来发现它不够，正确方向是
**进程退出清权威**（herdr 的做法），**不是**加时间窗口 —— 时间窗口是这套模型建立时
要消灭的那条错路。

> 任务 `12-03` 之后，这条路径只在「身份**还没**升级」的行上成立：一旦这一行被认成 agent
> （§14），前台探测整条停用，而字节腿也已被注册表拒收 —— 状态只剩 hook / CLI 自报。
> 所以「agent 退出后回到 shell」不会有任何来源把它改回来（身份是粘性的，这是有意的）。

#### 已知的语义漂移（记录在案，不修）

纯 shell 里手动起的 agent CLI，其 `turn` 会按**命令边界**增长而不是「用户输入边界」：
每条命令的起止都翻轮（仅限**身份未升级**的行，见上一节末尾的注解）。`turn` 只用于比较（不落库、不上 wire），所以可接受；但**不要**
据此推断「用户提交了几轮」—— 那个数字只有 `turn_count`（`TurnFinished` 累计）能给，
且同样只对 agent 会话有意义。

#### 用例与变异验证

- `registry::tests`：`a_repeated_identical_claim_does_not_advance_the_turn`、
  `a_finished_claim_survives_a_repeated_started_claim`（D1 的最小复现）、
  `a_repeated_claim_still_refreshes_the_timestamp`、`a_changed_claim_does_advance_the_turn`
  （幂等不得吞掉真实转变）。
- `wiring::pty::tests`：`a_level_answer_is_applied_only_when_it_changes`、
  `an_agent_terminal_never_probes_the_foreground`（agent 登记 ⇒ 探测零调用）、
  `a_plain_shell_hosting_an_agent_cli_lets_the_hook_win`（rank 分流 + 电平重发零写入 + 边沿翻轮）。

**变异验证**（协议见 `unit-test/backend-testing.md`）：摘掉 `repeated` 判定 ⇒ 两条 D1 用例变红；
让 `tick` 忽略 `last` ⇒ `a_level_answer_is_applied_only_when_it_changes` 变红；
让 `tick` 忽略 `enabled` ⇒ `an_agent_terminal_never_probes_the_foreground` 变红。

**注意（实测）**：只摘 `last` 判定时 `version()` 断言**不会**红 —— R2 幂等把它兜住了。
这正是必须同时断言「重复拍的返回是 `Unchanged`」的原因：**R2 会掩盖 R1 的缺失**，
而 R1 的缺失会让 agent 终端继续付 10 次/秒的系统调用。

### 12. 来源的发言范围：字节活动只对纯 shell（2026-12，同任务）

> §11 讲「谁能推进轮次」，本节讲**同一个原则的另一面**：一个来源只允许在它真的携带
> 信息的地方发言。§11 用它处理了前台探测（agent 终端不探测），本节用它处理字节活动。

#### 实测（2026-12 真机，真实 pi TUI 完全空闲 25 秒、零输入）

```
总字节 = 250   读取次数 = 27   最大间隔 = 1003ms   超过 2000ms 的静默间隔 = 0
```

那 250 字节是**光标闪烁**（`ESC[1G ESC[?25l`，约 900ms 一次、约 10B）。
`RUNNING_WINDOW = 2s` 的判据是「2 秒没输出 ⇒ 撤诉」—— 闪烁每 900ms 敲一次门，窗口
**永远攒不满** ⇒ `Activity`(rank 1) 永久声称 `Running`，而它是 rank 1，没有更高来源时
无人能推翻它。任何窗口值都治不了：

| 调整 | 后果 |
| --- | --- |
| 调大 | 每 3 秒掉一次未知再被闪回来（更差的抖动） |
| 调小 | 真在跑的长静默命令掉未知 |

**「闪烁 ≠ 工作」在窗口的语义之外**，所以判据不是窗口而是**会话形态**：

| 来源 | 纯 shell | agent TUI |
| --- | --- | --- |
| 前台进程组 | 有信息（命令在跑 / 不在跑） | 无信息（CLI 永远占着前台） |
| 字节活动 | 有信息（真输出停了 = 空闲） | **无信息**（光标闪烁持续输出） |

#### 落点

`OutputActivity::new(channel, bytes_carry_evidence)`；`poll` 的**整段**字节推断
（`apply_activity` 与 `revoke_activity` 两条臂）受它控制。两个构造点都传
`LiveTerminal::is_plain_shell()`：`terminal/services.rs`（Local/WSL）与
`terminal/remote.rs`（SSH）。`observe()` **不变** —— 它还要喂 CLI 状态扫描器
（codex 的 OSC 7501），那条腿是**事件**不是采样，关掉字节推断照样工作。

#### D4：pi 的开工腿（必须与上面的门控同批）

`neeko-pi-status.ts` 的 `agent_start` 原先只做本地记账（`turnOpen = true`），**不发网络**；
pi 一个回合进行中**零上报**（`agent_settled` 是唯一完成腿）。所以关掉字节推断后，
整个回合会显示未知。修法是 `agent_start` 补发 `turn_started`：

| 时刻 | 来源 | 状态 |
| --- | --- | --- |
| 用户提交 → agent 开工 | Hook `turn_started`(4) | `running` |
| 回合结束 | Hook `turn_completed`(4) | `ready`（rank 1 的活动推不动它） |
| 恢复后停在提示符、本会话从未开工 | 无来源 | `unverified`（诚实，不是假的 running） |

**OMP 变体同一条腿（实施时补）**：`neeko-omp-status.ts` 是从 pi 模板派生的，但它的
`agent_start` 段**从未存在**（OMP 没有花名册）。关掉字节推断后它会整轮显示「未知」。
两个模板各自被 `include_str!` 内嵌、各自安装 —— **一个补了一个没补是本缺口最容易发生的形态**，
所以有两条独立用例（`pi_template_reports_the_turn_start_leg` /
`omp_template_reports_the_turn_start_leg`）。新增 CLI 模板时，先问「它的开工腿在哪」。

模板由 `include_str!` 内嵌、install 写入用户目录，**归属标记是内容寻址的**
（`shim/ownership.rs` 的 `content_token(template)` + `write_shim_if_stale` 的全文比较）——
改模板即触发重装，不需要手改版本号。

#### 代价（要说清楚）

没装 hooks 的 agent 会话会显示「未知」而不是「运行中」。这是诚实的方向：此前的「运行中」
是拿一个闪烁光标编出来的，而本域整个任务序列就是为了消灭这类编造。`unverified` 的
tooltip 已经给出路（装 hooks 后可改善）。

#### 用例与变异验证

- `wiring::pty::tests`：`an_agent_terminal_ignores_byte_activity`、
  `a_plain_shell_still_infers_from_bytes`（差分夹具）、
  `an_agent_without_a_channel_stays_unverified`。
- `agent::hooks::templates::tests::pi_template_reports_the_turn_start_leg` /
  `omp_template_reports_the_turn_start_leg`（每个变体一条，互不代偿）：判据落在
  `agent_start` 的 **handler 体内**（`handler_body` 辅助函数）且**剔掉行注释** ——
  `post("turn_started"` 在花名册那条路径也出现一次，整份 `contains` 会在「开工腿被删、
  花名册那条还在」时变绿。连带把花名册的锚点收紧成 `post("turn_started", lastSessionId,`。
- 变异验证（实测）：拆掉 `poll` 里的 `bytes_carry_evidence` 判据 ⇒ 前两条同时变红
  （`agent 终端的字节不得写注册表` / `assertion failed: !agent.poll(..)`）；
  把 `agent_start` 的那行 `void post(...)` 改成注释 ⇒ 模板用例变红（说明 `strip_line_comments`
  与 handler 范围两者都真的在起作用）。

### 13. 行与会话是两层身份：`new` / `/new` 后必须改绑（2026-12，任务 `12-02-live-session-new-conversation`）

侧栏一行与它承载的「会话」不是同一个东西：

```
行（row）              = neeko session_id         — PTY 级，随进程树继承，一个终端一个，稳定
  └─ 会话（conversation）= native_session_id      — CLI 级，可以换（new / /new / resume 到别的文件）
```

属于**会话**的字段：`native_session_id`、`title` / `title_source`、`turn` / `observations`、`state`。
属于**行**的字段：`session_id`、`workspace`、`cwd`、`agent_id`、`kind`、`attribution`、
`has_user_input`（用户用过这个终端）、`turn_count`（行的历史计数，工作项 settle 消费）、
`docked_only`（**前端写回的事实**：只由右侧 dock 承载 ⇒ 左侧列表不列；不参与状态机，
也不随换会话改绑 —— 它描述的是「这条行现在挂在哪块面板」，见 `state-management.md`）。

**事故**：`Registry::record_native_session_id` 曾是 first-writer-wins，注释的理由是「CLI 的同一条
会话后续上报里 native id 不会变」—— 它把**行**当成了**会话**。`/new` 之后这条行永远指着第一个
会话：点行恢复执行 `--resume <旧 id>` 打开旧对话（现象 A）；标题也换不掉（现象 B），因为
`resolve_title` 的「`Prompt` 只命名一次」闸门读的是 `has_real_title()`，旧标题一直非空。

**契约**（`Registry::record_native_session_id` 的真值表）：

| 已记录 | 上报 | 结论 |
| --- | --- | --- |
| `None` | 非空 | `Recorded`：落盘，**不 bump**（UI 没有可见变化） |
| 同一个 id | 非空 | `Unchanged`：零写入 |
| 不同 id | 非空且**权威** | `Rebound`：原子转移 + 落盘 + **bump** |
| 不同 id | 非空但**信息** | `Rejected`：保留旧身份 |

1. **改绑只认权威事件**（`ReportAuthority`）。判据只有一份：`wiring::hooks::authoritative_signal`
   的返回值 —— 在 `project` 里**算一次、用两次**（身份写入 + 状态分派）。信息事件携带的 id 可能
   来自子会话（第 39 轮事故），而模板是数据，注册表不能假设数据永远对。**新接 CLI 必须先有
   子会话门，才能把它的生命周期事件放进权威白名单**。

   **唯一例外：`session_started`**（pi / omp 的 `session_start` 模板事件，以及 Claude 兼容面
   `CLAUDE_COMPAT_ENTRIES` 的 `SessionStart`：claude / codebuddy / qoder / codex hooks.json）。它不经 `authoritative_signal`，
   而是走 identity-only 分支：`record_native_session_id(Authoritative)` + `report(engage=false)`
   （不置 `has_user_input`、不记状态观察、不翻轮）。存在理由：`/new` 立刻换会话，若只等下一轮
   `turn_started` 才改绑，期间侧栏与重启恢复都还指旧会话（`session_started_rebinds_the_row_immediately`
   与 `session_started_on_a_fresh_row_records_identity_without_engaging`）。安全性依赖同一前置条件：
   两个模板都经 `onStatus` 子会话门（`templates_gate_child_sessions_at_a_single_registration_point`）
   且 `session_start` 携带的是 `sessionIdOf(ctx)`。
2. **改绑是原子转移，不是字段级散写**（`registry::rebind_conversation`）：换 id、标题回落到构造态
   （空串 + `Placeholder`，`upgrade_title` 仍是唯一的**文本**写点）、`turn = 0`、清空观察、非终态
   行置 `Unverified`。`has_user_input` / `turn_count` 不动 —— 它们属于行。
3. **顺序是契约**：改绑必须在同一个上报的标题解析**之前**。反过来的症状是 claude / codebuddy /
   qoder（主题唯一来源 `UserPromptSubmit.prompt`）换会话后永久保留旧名字。
4. **`User` 标题跨换会话存活**（`title::survives_conversation_switch`）：用户亲手写的名字属于这一行。
5. **改绑要 bump**：`native_session_id` 在 wire 上（`SessionView`），前端用它铸 conversation 定位键
   （`conversationIdOf`，任务面板用）；标题也同批变了。首次记录仍不 bump。

### 14. 行的身份可以被行自己学会一次（2026-12，任务 `12-03-agent-command-detection`）

`agent_id` 原先是**创建期只读**的事实：前端建 PTY 时显式传入，之后永不改变。于是「在纯 shell
里手敲 `claude`」这条真实用法整条落在判据之外 —— 图标是终端、行文本被当标题、点行不走
`--resume`、字节推断与前台探测还在为一个 agent TUI 说话（§12 的两条腿本该关掉）。

#### 契约

1. **一次性 + 单向**：`Registry::promote_agent_identity` 做 `None → Some` 的原子转移，
   之后不再改判、**不回退**。拒绝矩阵：未知会话 / `kind != Terminal` / 已是 agent /
   `state.is_terminal()` ⇒ `false` 且**零写入**（不 bump、不落盘）。
2. **顺序是契约**：`report_terminal_input` 先 `resolve`（锁外）→ `promote` → **再**裁决这一行
   能不能命名。反过来会把 `claude` 写成 `Prompt` 标题，而 `Prompt` 只能被更强的来源覆盖 ⇒
   无 hook 的 agent 永久叫 `claude`（`session-title-domain.md` §3 第 4 条）。
3. **锁序**：端口（`AgentCommandResolver`）内部锁 `AgentManager`，所以只能在取注册表锁
   **之前**调用 —— 绝不在 `mutate` 闭包里调（嵌套顺序由调用点决定 = 未来死锁的形状）。
   生产实现是**组合根适配** `app::AgentManagerResolver`（只做「锁一次 → 转调纯判据 → 放锁」，
   持锁期间不回调注册表）—— 放在 `app/` 而不是 `agent/manager.rs`，理由与
   `app::RegistryMemberSessions` 同：**接线归组合根，两个域都不认识对方的内部结构**。
   默认值是恒 `None` 的 `NoopAgentCommandResolver`：未接线时行为逐字等于本任务之前。
   **热路径**：身份已定的行不再问端口（`report_terminal_input` 的 `!session_has_agent` 短路）——
   agent TUI 里用户每发一条消息都走这条路径，而答案在升级之后不会再变。
4. **判据住在 agent 域**：`AgentManager::resolve_command(line) -> Option<&str>`（纯函数、无 IO）。
   只回答「首个可执行 token 的 basename 是否命中某个 `AgentConfig.command` 的 basename」：
   剥一层 `NAME=value` / `sudo` / `env` 前缀、去引号、取 `file_name`、剥 Windows 可执行后缀
   （字符串判据，**不带 `#[cfg]`** —— 红线 10 管的是平台能力）。不解析 `npx` / 别名 / `$(...)`，
   也不看参数（`codex --version` 会被判成启动，已记录为取舍）。`cd x && claude` 这类串联同样
   不识别（判据只看**首个** token）—— 认不出的代价只是这一行保持今天的纯 shell 语义。
5. **身份升级后两条证据腿必须同时静默**（§12 的动态版）：

   | 腿 | 落点 | 形式 |
   | --- | --- | --- |
   | 字节活动 | `apply_signal` / `revoke_activity` 的闭包开头 | `entry.agent_id.is_some()` ⇒ 拒收（生产者照旧每拍调用，**注册表拒收**） |
   | 前台进程组 | `wiring::pty::ForegroundEdge::tick(enabled, probe)` | `enabled` **每拍**由 `is_plain_shell() && !session_has_agent(id)` 算出；`false` ⇒ 不调用探测函数 |

   `ForegroundEdge` 的 `enabled` **不能是构造期字段**：身份可以在运行期变，构造那一刻的快照
   会永远说「这是纯 shell」。`session_has_agent` 是新增的**廉价读**（锁内 `HashMap` 查一次，
   不 clone `SessionEntry`）—— 它每 100ms 被调用，`entry()` 会每拍克隆一份观察向量。

6. **`state` 不变量的第三个执行点**：升级前纯 shell 的字节推断可能刚写下
   `{Running, Activity}`，而升级后 `revoke_activity` 已被守卫拦住 ⇒ 不在这里删掉，它就是一条
   **永远没人能推翻的 `Running`**。所以 `promote_agent_identity` 必须
   `observations.retain(|o| o.source != Source::Activity)` + 重新仲裁 + 更新时间戳。
   只丢 `Activity`：hook / CLI 的结论不依赖会话形态，仍然作数。
   护栏：`state_always_equals_the_arbitrated_result` 的序列里含升级那一步（缺它时
   「升级后永远没人能推翻的 Running」没有任何用例能抓到）。

7. **身份是粘性的**：`claude` 退出、shell 回到提示符后，这一行仍是 `claude-code`，字节推断与
   前台探测**不再为该行工作**。回退需要可靠的「agent 进程已退出」事实，我们没有
   （前台回到 shell ≠ 进程退出；`turn_completed` 是回合结束，不是进程退出；跟踪子进程树在
   ConPTY / WSL / SSH 上不可行）。语义是「这个终端是用来跑 Claude 的」；要回到纯 shell 语义
   就新开一个终端 —— 与 agent tab 的语义一致。**不引入第三种身份状态**（`kind` 词表不动）。

8. **落盘**：升级后的身份必须写穿到**已存在**的持久化行 —— `session_cursors` 的 upsert UPDATE
   列表要含 `agent_id` / `agent_kind`，而 `ResumeCursor::with_creation_fields_of` **不得**冻结
   它们（只冻结 `model` / `runtime_mode` / `started_at`）。漏任一处，升级只在内存里成立，
   重启后这一行静默退回纯 shell。

9. **升级时标题按来源回落**（`title::survives_agent_promotion`）：纯 shell 行上的 `Prompt` 是
   **命令文本**（`ls` / `npm test`），升级后它不再是这一行的主题 —— 不清掉就是「Claude 图标 +
   标题 `npm test`」。`User`（用户写的名字属于这一行）与 `Native`（CLI 自述）都留。
   与 `survives_conversation_switch`（换会话）**不是**同一条判据：那条连 `Native` 也丢。
   代价与缺口 3 同向：清掉之后该行要等 agent 自己的标题才重新进侧栏。

#### 已知缺口（登记在案，本任务不做）

1. **codex 的 OSC 7501 自报拿不到**：`OutputActivity` 的 `channel` 由 `cli_status::channel_for`
   在 PTY 创建期定死，手工启动的行升级后仍是 `channel = None` ⇒ 只剩 hook 腿。
2. **终端历史继续录制**：`HistoryPlan` 在创建期决定，纯 shell 升级后仍会把 agent TUI 的整屏
   重绘写进历史日志。这是**既有**行为，不是本任务引入的回归。
3. **无 hook 的 agent（gemini / grok / reasonix）手工启动后该行不进侧栏**：占位标签不算标题
   （`isNamedSession`），与从侧栏打开这些 agent 的 tab 一致。正确出路是让**启动命令那一行**
   命名，不是放宽 `isListedSession`。

#### 用例与变异验证

- `agent::manager::tests`（**纯判据**，agent 域）：`resolves_a_bare_command` /
  `resolves_an_absolute_path` / `strips_env_assignments_and_sudo` /
  `rejects_a_command_mentioned_mid_line` / `matches_custom_agents_by_their_own_command` /
  `strips_quotes_and_windows_suffixes` / `first_registered_agent_wins_on_a_shared_command`。
- `app::live_session_agents::tests`（**端口适配器**，组合根）：
  `the_production_resolver_answers_from_the_agent_manager` /
  `a_poisoned_agent_manager_lock_disables_detection_without_panicking`。
- `registry::tests::agent_identity`：`a_registry_without_a_resolver_never_promotes_identity`
  （回滚点）/ `a_launch_command_promotes_the_row_and_does_not_name_it`（含全链路 `state` 断言）/
  `a_settled_row_never_asks_the_resolver_again`（热路径短路）/ `promotion_is_one_way` /
  `promotion_drops_stale_activity_and_re_arbitrates` / `promotion_keeps_the_hook_conclusion` /
  `promotion_drops_the_shell_command_title` / `promotion_keeps_a_user_title` /
  `promotion_is_refused_for_agent_and_chat_rows` / `promotion_is_refused_for_a_terminal_state_row` /
  `revoke_activity_never_touches_a_row_that_has_an_agent` / `a_plain_shell_still_names_the_row_from_its_input`
  （差分夹具：同一行文本、不同身份 ⇒ 两种结论）。
- `wiring::pty::tests`：`a_row_promoted_to_an_agent_ignores_byte_activity`、
  `a_promoted_row_never_probes_the_foreground`。
- `app_state::tests::the_assembled_registry_learns_identity_from_the_shared_agent_table`（组合根
  接线，**行为口径**：源码字符串证不了「接的是个会说话的实现」）；`boot::tests::a_promoted_row_comes_back_as_an_agent_after_a_restart`、
  `cursor::tests::a_promoted_row_persists_the_learned_identity`、
  `session_store::tests::a_learned_agent_identity_overwrites_the_existing_row`（R6 全链）。
- 变异验证（实测）：摘 `apply_signal` 的 `from_activity` 守卫 ⇒ 字节腿用例红；摘 `tick` 的
  `enabled` 判据 ⇒ 两条前台用例红；摘升级的 `retain` ⇒ 三条红；摘 upsert 的
  `agent_id = excluded.agent_id` ⇒ 重启用例红；把「先升级再裁决标题」换回反序 ⇒ 两条红；
  摘 `kind != Terminal` 或 `revoke_activity` 的守卫 ⇒ 各自的用例红；摘升级里的
  `survives_agent_promotion` 回落 ⇒ `promotion_drops_the_shell_command_title` 红；
  摘 `report_terminal_input` 的 `!session_has_agent` 短路 ⇒ `a_settled_row_never_asks_the_resolver_again` 红。

### 15. 多 tab 分区：行内 tab 集合与唯一行级投影（2026-12，任务 `12-21-opencode-multi-tab-live-sessions`）

**场景**：opencode 2.x 一个 TUI 进程可承载多个 session tab（`Ctrl+X N` 新建、`Ctrl+Tab` / `M-Up`/`M-Down`
切换、`Ctrl+X W` 关闭、`Ctrl+X L` 列表删除）。每个 tab 是一个原生 session（`agent_session_id`），
但 Neeko 侧的行身份仍是 PTY 的 `session_id` —— 第一阶段**不把 tab 拆成多行**，tab 是行内集合。

**数据模型**（`live_sessions/entry.rs`）：

```rust
pub struct TabState {
    pub native_session_id: String,
    pub state: SessionState,
    pub title: String,                    // 空串 = Placeholder（同既有标题不变量）
    pub title_source: TitleSource,
    pub turn: u32,
    pub observations: Vec<evidence::Observation>,
    pub last_activity_at: DateTime<Utc>,  // 删除 active 后挑继任者；权力/状态事件刷新
}
// SessionEntry 新增：
pub tabs: BTreeMap<String, TabState>, // 空 = 未进入 tab 模式（既有单会话路径逐字不变）
pub active_tab: Option<String>,       // 当前查看的 tab；tabs 为空时恒 None
pub line_ended: bool,                 // PTY 终止后置位；吸收迟到 tab 族/权力事件，防复活
```

**不变量**（`registry/tests.rs::assert_tab_invariants` 每步校验）：

1. `entry.has_tabs() ⟺ active_tab.is_some()`；`has_tabs()` 时 `active_tab ∈ tabs.keys()`。
2. `has_tabs()` 时：`entry.state == aggregate_states(tabs.values().map(|t| t.state)).unwrap_or(Unverified)`；
   每个 tab `state == arbitrate(&tab.observations, tab.turn).unwrap_or(Unverified)`。
3. `!has_tabs()` 时：既有行级 `state == arbitrate(&entry.observations, entry.turn)` 不变量原样保留。
4. 标题空串与 `TitleSource::Placeholder` 等价（行级与 tab 级都成立）。
5. `tabs` / `active_tab` / `line_ended` **不持久化**：`session_cursors` 仍单行，存 active tab 的
   `native_session_id` 与行级展示；`ResumeCursor` 恢复时 tabs 恒空、`active_tab = None`、
   `line_ended = false`（`persistence_projects_active_tab_and_restore_never_creates_tabs`）。

**状态聚合**（`evidence::aggregate_states`，纯函数）：优先级
`AwaitingApproval(5) > Running(4) > Failed(3) > Ready(2) > Unverified(1) > Stopped(0)`。
空输入 → `None`（行按 `Unverified`）；「全部终态才 `Stopped`」= 只有所有 tab 均 `Stopped` 才
`Stopped`，存在 `Failed` 时 `Failed` 胜出，混有非终态时非终态胜出。纯 shell / chat 不进入该分区，
行级状态行为逐字不变。

**判定核心的入参是 `evidence::EvidenceCursor`**：`SessionEntry`（单会话行）与 `TabState`（tab）
都持 `state` / `observations` / `turn` 三项，合成一个 `EvidenceCursor` 传给 `advance_evidence`
—— 两个形态共用一份规则，不各写一份策略。`end_line_with_tabs` 也按 `apply_signal` 算出的
同一 `declared` source 记账（`Stopped` 的来源由它决定，不再硬编码）。

**写入与路由**：

- **仅 tab 族事件惰性进入 tab 模式**：`session_viewed` / `session_renamed` / `session_deleted`
  （`wiring/hooks.rs::tab_event_of` 唯一映射 → `Registry::report_tab_event`）。未收到 tab 族事件时
  单会话路径逐字不变（`single_session_path_never_enters_tab_mode_without_tab_events`）。
- **进入瞬间迁移**：`enter_tab_mode` 把既有行级 `native_session_id` seed 成首个 tab（行级观察、
  轮次与行级真标题迁入；`TitleSource::User` 不迁入、留在行级）。
- **`session_viewed`（`TabEventKind::Viewed`）**：创建/更新目标 tab、刷新 `last_activity_at`、
  置为目标 `active_tab` 并重投影行级展示。缺省标题不覆盖已有标题、不查 conversation 缓存。
- **`session_renamed`（`Renamed`）**：只更新目标 tab 标题（`upgrade_tab_title`），**不改 active**
  （后台改名不抢行标题）；tabs 为空且无 active 时首条 renamed 顺带设 active。
- **`session_deleted`（`Deleted`）**：仅从 `tabs` 移除目标 tab；不解析/不消费载荷标题、不查缓存；
  active 失效时按 `next_active_tab` 挑 `last_activity_at` 最大者（同刻按 native id 升序取首）；
  tabs 清空即退出 tab 模式（非 User 行回 Placeholder；User 行标题保留）。
- **权威信号统一入口**（`Registry::report_authoritative_signal`）：`turn_started` / `turn_completed` /
  `approval_requested` / `input_requested` / `session_failed` 由**注册表自己**按 `has_tabs` 分派
  （`wiring/hooks.rs::project` 不再读 `has_tabs`，路由判据不外泄）：tab 模式 ⇒
  `report_authoritative_tab`（不再调用 `record_native_session_id`）；单会话 ⇒ 先写 native id
  再解析标题（换会话会清旧标题）后走 `report_authoritative`。标题解析以闭包延后传入，
  调用方不需要知道两条腿的时序差异。仅 `TurnStarted` 把 `active_tab` 切到目标 tab（用户交互信号）；
  `TurnFinished` / 审批 / 失败永不改 active；状态与轮次只写目标 tab；`TurnFinished` 使目标 tab
  状态变化时行级 `turn_count += 1`（同结论重复事件幂等）。
- **标题解析的窄接口** `Registry::title_target(session_id, native_id)`：回 `(目标是否已有真标题,
  agent_id)`，让 `resolve_title` 不必克隆整个 `SessionEntry`（含 tabs / observations），
  tab 形状也不必泄漏到接线层。
- **唯一行级投影写点** `refresh_line_projection(entry)`（每次 tab 变化后调用）：tabs 模式下行级
  `title` / `title_source` / `state` / `native_session_id` 全部由它重算（active tab 决定 native id）；
  **本函数绝不触碰 `updated_at`**（它只重算展示投影）。任何旁路写入都视为违规：
  - `Registry::report` 在 tabs 模式拒绝非 `User` 标题（`User` 与 `set_title` 一致允许写行级）；
  - `record_native_session_id` 在 tabs 模式返回 `Rejected`（行级 native id 只镜像 active tab）；
  - `apply` / `apply_activity` 在 tabs 模式下只有 PTY 终态信号生效，非终态行级信号忽略（不覆盖
    tab 聚合）；
  - `report_authoritative`（单会话权威入口）在 tabs 模式返回 `false` ——
    `report_authoritative_signal` 的路由读与写入不在同一把锁里，这是**并发窗口的兜底**
    （`report_authoritative_cannot_bypass_tab_aggregation`）；
  - 未知信息事件只经既有路径且不得绕过 `refresh_line_projection` 改写 tabs 模式行级标题。
- **`updated_at` 口径（最近运行状态变化时刻，不是最近查看 / 编辑）**：只在**行级 `state` 经执行信号
  真实迁移**时刷新 —— 单会话走 `apply_transition`（含 `end_line_with_tabs` 的 PTY 终态），tabs 模式由
  `apply_authoritative_tab_event` 在行聚合 `state` 变化时刷新；`Viewed` / `Renamed` / `Deleted` 等 tab 族事件
  即使改变了行级 `title` / `native_session_id` 也**绝不**刷新它。改名、`report` 纯标题升级、
  `report_first`、`report_user_input`（仅输入置位，随后运行信号会刷）、`has_user_input` 置位、
  `promote_agent_identity`、`rebind_conversation` 本身、安静撤诉（`revoke_activity`，Running → Unverified
  也非运行活动）都不刷新它。每次刷新都伴随行 `state` 迁移（必致 `changed = true` → bump 版本；权威路径
  同步写穿 `last_activity`），因此内存、wire 与库三者不会漂移。唯一例外是 `adopt`：新 PTY 是旧会话的
  延续，从 `from` 继承 `updated_at`（不取新进程出生时间），使点击 `Stopped` 行续看不改相对时间与位置
  （判据 `adopt_keeps_source_updated_at_and_row_position`）。其余判据：
  `viewing_and_renaming_tabs_do_not_refresh_updated_at_only_running_does`、
  `single_session_non_run_writes_and_quiet_revoke_do_not_refresh_updated_at`、
  `user_title_shadowed_tab_rename_bumps_without_refreshing_updated_at`。
- **快照排序**（`Registry::snapshot`）：`workspace.key()` 升序 → **运行优先组**（`state.is_busy()` =
  `Running` | `AwaitingApproval`）在前 → 组内 `updated_at` 倒序 → `session_id` 兜底。侧栏行尾相对时间
  与次排序键同源（都是 `updatedAt`），而运行状态本身是第一优先级。判据
  `snapshot_orders_by_unit_then_busy_group_then_recently_run`。
- **行终态守卫**：`line_ended` 由 PTY 终态信号（`Exited` / `Failed` / `Stopped` / `Closed`）触发；
  tabs 模式下调 `end_line_with_tabs` 清空 tabs/active、落行级终态并置 `line_ended`，随后迟到的
  tab 族/权威事件全部被吸收（`report_tab_event` / `report_authoritative_tab` 见 `line_has_ended`
  直接返回 `false`）。单会话行 PTY 退出后同样置 `line_ended`，吸收迟到 tab 族事件。
- **锁与写穿**：`report_tab_event` / `report_authoritative_tab` 都经 `route_tab` 走 `mutate`
  （单次加锁完成读改写）→ `finish`（锁外 bump 一次版本 + `persist_entry` 写穿侧栏行）；
  `report_authoritative_signal` 是路由入口（内部再调上述两者或单会话路径）；`adopt` 不继承源行的 tabs
  （`adopt_does_not_inherit_tabs`）。

**测试锚点**（`live_sessions/registry/tests.rs`、`live_sessions/wiring/hooks.rs`；全量 `live_sessions` 268 passed）：

- 聚合纯函数：`aggregate_states_priority_matrix_is_total_and_order_independent`、
  `aggregate_states_preserves_single_and_uniform_terminal_sets`、`aggregate_states_representative_triples`。
- 路由/投影：`lazy_entry_migrates_row_evidence_and_keeps_previous_title`、
  `lazy_entry_does_not_migrate_user_title_into_seeded_tab`、
  `viewed_creates_unknown_tab_switches_active_and_updates_projection`、
  `viewed_is_idempotent_and_refreshes_existing_tab_projection`、
  `renamed_updates_target_tab_without_changing_active`、
  `renamed_prompt_names_only_once_and_weak_source_does_not_overwrite`、
  `authoritative_tab_updates_target_tab_and_aggregates_line_state`、
  `background_tab_completion_does_not_steal_title_or_active`、
  `authoritative_tab_turn_count_and_updated_at_follow_row_projection`、
  `viewing_and_renaming_tabs_do_not_refresh_updated_at_only_running_does`、
  `single_session_non_run_writes_and_quiet_revoke_do_not_refresh_updated_at`、
  `user_title_shadowed_tab_rename_bumps_without_refreshing_updated_at`、
  `repeated_tab_turn_finished_does_not_double_count`、
  `deleted_non_active_keeps_active_and_title`、
  `deleted_active_picks_most_recent_tab_with_native_id_tiebreak`、
  `deleted_last_tab_resets_placeholder_projection_but_keeps_user_title`、
  `deleted_on_the_rows_own_native_id_seeds_then_clears_without_ending_the_line`、
  `user_title_survives_tab_switch_rename_and_delete`、
  `report_in_tabs_mode_cannot_bypass_line_projection`、
  `report_authoritative_cannot_bypass_tab_aggregation`。
- 守卫/终态/持久化：`terminal_signal_in_tabs_mode_clears_tabs_and_ends_line`、
  `pt_exit_guard_ignores_late_tab_events_for_single_session_rows`、
  `non_terminal_row_signals_are_ignored_in_tabs_mode`、
  `report_user_input_in_tabs_mode_only_sets_user_input`、
  `record_native_session_id_is_rejected_in_tab_mode`、
  `single_session_path_never_enters_tab_mode_without_tab_events`、
  `persistence_projects_active_tab_and_restore_never_creates_tabs`、
  `adopt_does_not_inherit_tabs`、`tab_invariants_hold_across_all_tab_operations`。
- hooks 分派（`wiring/hooks.rs`，36 passed）：`tab_event_of_maps_only_the_three_tab_keys`、
  `tab_event_keys_route_viewed_renamed_and_deleted`、
  `session_viewed_without_title_keeps_existing_title_and_skips_cache`、
  `session_deleted_ignores_payload_title_and_cache`、
  `tabs_mode_authoritative_signals_route_to_target_tab`、
  `tabs_prompt_names_only_once_per_target_tab`、
  `tabs_cache_fallback_is_scoped_per_target_tab_and_trimmed`、
  `tabs_informational_event_cannot_bypass_line_projection`、
  `unattributed_tab_event_is_dropped_without_entering_tab_mode`、
  `single_session_to_tab_mode_switch_migrates_then_routes_authoritatively`。
- 真机验收记录（真事件载荷 + 进程树 + fail-open）：任务目录 `acceptance.md` 与
  `research/acceptance-assets/posts.jsonl`。

### 16. 标题观察回调与无 env hook 归属（2026-12-28，任务 `12-28-live-session-title-observation-callback`）

- **ConversationManager → live**：`set_title_observer` 注册回调；扫描 / hydrate / `update_meta`
  在缓存锁外发 `(agent_id, native_id, title, TitleSource)`（只有真标题且有效值变化）。
  组合根调用 `wiring::conversation::attach_title_observer` 接到 `Registry::set_title_for_native`：
  单把锁内按 `agent_id + native_id` 更新所有匹配存活行（非 tab 行与 `User` 走 `upgrade_title`；tab 行只改
  已存在目标 tab 的 `upgrade_tab_title` 并 `refresh_line_projection`，不 `ensure_tab`、不刷 `last_activity_at`、
  不改 `active_tab`），经 `finish_batch` 一次 bump + 闸门内写穿后才 `emit_changed`。`User` 与更强标题
  不被弱来源覆盖；同标题重复上报零写入。
- **Codex 归属兜底**：`AgentDescriptor.hook_process_env == SharedDaemon` 的来源在 `project` 中允许
  无 `hints.neeko_session_id` 的归属（见 agent-hooks-domain.md「Codex 共享 daemon hook 的归属兜底」）；
  `SessionEntry.last_input_seq` 仅内存保存，`report_terminal_input` 每次提交更新（不改变可见/版本）。
- **测试锚点**：`registry::tests::set_title_for_native_*`（updates_only / ignores_ended_rows /
  keeps_user_title_on_row_in_tab_mode / does_not_refresh_tab_activity）、
  `resolve_hook_session_matches_unique_live_terminal_ignoring_stopped_rows`、
  `resolve_hook_session_uses_latest_user_input_to_break_ambiguity`、
  `wiring::conversation::tests::scan_title_reaches_live_row_and_emits_only_on_real_change`、
  `conversation::manager::tests::scan_reports_new_title_once_with_source` /
  `placeholder_only_scan_does_not_notify_title_observer` /
  `user_title_update_notifies_observer_as_user_source` / `prompt_candidate_keeps_prompt_source_in_observation`。
