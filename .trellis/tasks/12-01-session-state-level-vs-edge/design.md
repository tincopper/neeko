# 技术设计：电平 vs 边沿 —— 采样型来源不得推进轮次

> 依赖 `prd.md`。本文讲**为什么这么修**，含与 herdr 的对照。

## 1. 今天的模型（事实，不是设想）

```
生产者                     接口                        消费者
────────────────────────────────────────────────────────────────
hook 上报        →  report_authoritative(signal)  ─┐
OSC 7501 / CLI   →  apply(signal)                 ─┤
PTY 输出活动     →  apply_activity()  (无 signal)  ─┼→ apply_transition(entry, signal, declared)
前台进程组探测   →  apply(signal)                 ─┤        │
用户提交输入     →  report_user_input()          ─┘        │
                                                            ▼
                                              turn = turn_after(turn, source, starts_turn)
                                              record(observations, {state, source, turn, at})
                                              state = arbitrate(observations, turn).unwrap_or(Unverified)
```

`arbitrate` 的三条规则（顺序即优先级）：终态吸收（跨轮）→ 当前轮过滤 → rank/at。

**关键：轮次是唯一的失效机制。** 没有时间窗口、没有权威门。旧结论怎么退场？靠翻轮
（`record` 里的 `retain(|o| o.turn >= observation.turn)`）。

于是模型隐含一条契约：

> **只有「发生了一次转变」才配推进轮次。** 重复的、持续的同一状态不是转变。

这条契约从来没被写下来，因为直到前台探测为止，所有来源都是天然的边沿：
hook 是事件、OSC 7501 是事件、用户输入是事件、输出活动是「有/无」的翻转。

## 2. 两个缺陷的机制

### D1 电平被喂进边沿接口

`terminal/services.rs` 的 watcher tick：

```rust
let probe = shell_is_in_foreground(fd, pid);       // 电平：现在前台是谁
if probe != last_foreground { /* 只在这里打日志 */ last_foreground = probe; }
if let Some(signal) = foreground_signal(probe) {
    registry.apply(&watch_id, signal);             // ← 每 100ms 都发
}
```

`apply` → `apply_transition` → `turn_after(entry.turn, Cli, /*starts_turn=*/true)`。
`Cli.rank() == 3 >= Screen.rank() == 2` ⇒ **每 100ms 翻一轮**。

翻轮的下一个动作是 `record`：

```rust
observations.retain(|o| o.turn >= observation.turn);   // 旧轮的观察全丢
```

于是 hook 刚写下的 `{Ready, Hook, turn=N}` 在 ≤100ms 后被 `{Running, Cli, turn=N+1}` 冲掉。
rank 4 > 3 只在**同一轮**内成立 —— 轮次不同，比较根本不发生。

`turn_after` 的注释已经点明了这个失效模式，只是当时针对的是 `Activity`：

> 输出活动持续不断，若它也能翻轮，每翻一次就把 hook / OSC 的真事实冲掉 ——
> 那正是「看起来一直在跑」的成因。

同一个形状，换了个来源。

### D2 作用域没门控

PRD（`11-30-shell-status-foreground` R4）写的是「只对纯 shell 生效」，实现里没有这道门：
`services.rs` 中 `is_plain_shell` 零出现。

agent 终端里，shell 启动 agent CLI 后前台一直是 CLI ⇒ 探测恒 `Some(false)` ⇒ 恒 `TurnStarted`。
与 D1 叠加 ⇒ 永久 `Running`，hook 无论说什么都被每 100ms 抹掉。

生产证据（`b30e7f78`，agent 终端）：

```
14:52:27.996  foreground=shell  ⇒ idle
14:52:28.203  foreground=other  ⇒ running     ← CLI 起来，此后永不回 shell
14:52:56      hook turn_completed → TurnFinished (rank 4)  ⇒ 状态没变
```

## 3. 与 herdr 的对照

herdr 的判定集中在 `src/terminal/state.rs`（文件头注释：*Effective state arbitration is
intentionally centralized here*）。

| 维度 | Neeko | herdr |
| --- | --- | --- |
| 权威表示 | rank 列表，每来源每轮一条 `Observation` | **单一槽** `hook_authority: Option<HookAuthority>`（`source` / `agent_label` / `state` / `reported_at` / `session_ref`） |
| 旧结论如何失效 | **翻轮**（用户输入 / 强来源 `TurnStarted`） | `reported_at` 新鲜度 + 会话身份 + **进程退出清槽** |
| 推断的角色 | `Screen` / `Activity` 进 rank 表 | `fallback_state` + 置信位（`visible_idle` / `visible_working` / `visible_blocker` / `skip_state_update`） |
| 前台进程组 | 我们把它做成一个**来源**（rank 3） | 只用来**识别前台是哪个 agent**，状态仍交给该 agent 的 hook / 屏幕规则 |
| 纯 shell | 我们推到 `Ready` / `Running` | 直接 `Unknown` |

文件头的三句话是它的模型摘要：

> Full lifecycle Herdr hook integrations are hook-authoritative while live; screen recovery
> remains only for session-only/custom hook paths and fallback detection. Process-exit updates
> clear matching hook authority before recomputing state.

**结论：我们的 rank 模型与 herdr 的取向一致**（hook 权威、进程退出是硬复位、推断只做兜底）。
不需要推倒重来。缺的是两件具体的东西：

1. **生产者契约**：herdr 没有采样型来源（它的屏幕规则是「一次检测一次结论」，不参与轮次），
   所以它的模型天然不暴露这个问题。我们加了采样型来源，就必须把契约补上。
2. **权威的失效故事**：herdr 用「进程退出清槽」；我们用「翻轮」。对纯 shell 里手动起的
   agent CLI，轮次没人翻 ⇒ hook 的结论会压住后续命令。本任务用「探测的边沿翻轮」补这个洞
   （§5.3），并在 spec 里记下：若它不够，正确方向是进程退出清权威，**不是**加时间窗口。

## 4. 候选修法与选型

### 候选 A：只做边沿检测（改调用点）

```rust
if probe != last_foreground {
    if let Some(signal) = foreground_signal(probe) { registry.apply(&watch_id, signal); }
    last_foreground = probe;
}
```

- ✅ 一行位置，立刻修掉 10 次/秒的翻轮。
- ❌ 纯调用方纪律。下一个采样型来源（屏幕推断、将来的 OSC 探针）会再犯一次，而这次的
  缺陷**没有任何日志或单点用例能看出来**（`turn` 不上 wire、不落库）。

### 候选 B：给采样型来源一个新 `Source`

`Source::Foreground`，rank 3，语义上「电平来源」。

- ❌ 会与 OSC 7501 的 `Cli`（同 rank 3）按 `at` 抢，产生无意义的抖动。
- ❌ rank 表本身没有错 —— 错的是「电平能不能翻轮」。用 rank 表达它属于把两个维度混在一起。

### 候选 C：幂等不变量（`apply_transition` 层）

同一来源在当前轮已持有**相同状态**的观察时，新信号不翻轮、不新增观察，只刷新 `at`。

```rust
let claimed = evidence_state_of(entry, signal)?;
let source  = source_of(signal, declared);
let same    = entry.observations.iter().any(|o| {
    o.turn == entry.turn && o.source == source && o.state == claimed
});
entry.turn = turn_after(entry.turn, source, starts_turn(signal) && !same);
```

- ✅ 结构性：任何来源重复同一结论都不可能翻轮，与调用方是否做边沿检测无关。
- ✅ 语义正确：重复的相同结论不携带新信息。
- ❌ 单独用它不够 —— 它不能阻止「第一条」电平在会话建立时写一条 `TurnStarted`（那是对的），
  也不能阻止 agent 终端被探测（D2）。

### 选型：A + C + 门控（D2）

| 层 | 改动 | 负责什么 |
| --- | --- | --- |
| 语义 | 探测只在答案变化时发信号（A） | 「电平不是边沿」这件事在调用点显式成立 |
| 防御 | `apply_transition` 幂等（C） | 下一个采样型来源再犯时不会静默烧掉轮次 |
| 作用域 | `is_plain_shell()` 门控（D2） | agent 会话的终端形态零参与 |

**为什么不只做 A**：本任务的教训正是「单点用例抓不到、日志看不出来」。C 是唯一能把它变成
不变量的位置。

**为什么不只做 C**：C 会让探测的第一次 `TurnStarted` 仍然生效（正确），但 agent 终端的
恒 `TurnStarted` 依然每 100ms 写一次（虽然不再翻轮，但仍是 10 次/秒的锁 + `bump` + emit）。
门控才是 D2 的正解。

## 5. 精确改法

### 5.1 探测边沿化（`terminal/services.rs`）

`registry.apply` 挪进 `if probe != last_foreground` 块。`last_foreground` 已经是现成的状态
（现在只用于日志），改完它同时承担「去重」职责 —— 一个状态两个用途，不需要新字段。

### 5.2 幂等（`live_sessions/registry.rs::apply_transition`）

如上 §4C。注意 `evidence_state_of` 的噪声判据（无待审批时的 `ApprovalResolved` 返回 `None`）
必须在 `same` 判定**之前**，否则会把噪声算成「同结论」。

### 5.3 作用域门控（`terminal/services.rs` + 参数）

`LiveTerminal::is_plain_shell()` 已有。把布尔值传进 `spawn_watcher_thread`（与既有
`master_fd` / `shell_pid` 同批参数），tick 内据此决定是否探测。

**判据是「不调用」，不是「调用了但忽略」** —— 后者会让 agent 终端继续付 10 次/秒的系统调用。

### 5.4 日志（R6）

保持现状（答案变化时一行）。答案不变时**什么都不打** —— 这本身就是「边沿生效」的可观测证据。

## 6. 用例（TDD，先红后绿）

| 层 | 用例 | 断言 |
| --- | --- | --- |
| `registry::tests` | `a_repeated_identical_claim_does_not_advance_the_turn` | 同来源同状态连发 5 次 `TurnStarted` ⇒ `turn` 只 +1，观察数不增 |
| `registry::tests` | `a_repeated_claim_still_refreshes_the_timestamp` | 第二条的 `at` 更新（同 rank 内「谁更新」仍可用） |
| `registry::tests` | `a_finished_claim_survives_a_repeated_started_claim` | hook `TurnFinished` 后同来源连发 `TurnStarted` ⇒ 仍 `Ready`（复现 D1 的最小形态） |
| `registry::tests` | `a_changed_claim_does_advance_the_turn` | `TurnStarted` → `TurnFinished` → `TurnStarted` ⇒ `turn` 增 2（幂等不能吞掉真实转变） |
| `wiring::pty::tests` | `a_level_answer_is_applied_only_when_it_changes` | 用可注入的探针替身连跑 5 tick ⇒ `version()` 只增 1 |
| `wiring::pty::tests` | `an_agent_terminal_never_probes_the_foreground` | agent 登记 ⇒ 探针零调用 |
| `wiring::pty::tests` | `a_plain_shell_hosting_an_agent_cli_lets_the_hook_win` | 探测 `Running`(rank 3) + hook `TurnFinished`(rank 4) ⇒ `Ready`；再翻边沿 ⇒ `Running` |

`version()` 是现成的可观测面（长轮询用），拿它断言「零写入」比数日志可靠。

## 7. 风险与回滚

| 步 | 回滚方式 |
| --- | --- |
| 5.1 | 把 `apply` 挪回块外（回到今天的行为，其余改动独立成立） |
| 5.2 | 删 `same` 判定，恢复无条件 `turn_after` |
| 5.3 | 传 `true` 恒定（等于不门控） |

三步互相独立，任一步都能单独回滚 —— 这是有意拆的：5.3 是作用域（D2），5.1/5.2 是轮次
（D1），两者的故障表现不同（前者恒 running，后者答完不 ready）。

**没有开关**：判据不可用即退回，不需要配置项（沿用前序任务的结论）。

## 8. 明确不做

- 不改 rank 表、不改 `SessionState` 词表。
- 不引入「权威时间窗口」（那会回到 `RUNNING_WINDOW` 的同一条错路）。
- 不修 hook 跨实例 fan-out。
- 不给交互式程序做「是否在等输入」的猜测（那需要 VT 模型）。

---

## 9. 追加：D3/D4（字节活动不是 TUI 的证据；pi 缺开工腿）

### 9.1 实测

```
pi TUI 空闲 25 秒、不输入任何东西：
总字节 = 250   读取次数 = 27   最大间隔 = 1003ms   超过 2000ms 的静默间隔 = 0
```

250 字节是光标闪烁（`ESC[1G ESC[?25l`，每约 900ms 一次、约 10 字节）。
`RUNNING_WINDOW = 2s` 永远攒不满 ⇒ `Activity`(rank 1) 永久声称 `Running`。

窗口调大调小都不解决：调大每 3 秒掉一次未知再被闪回来；调小真在跑的长静默命令掉未知。
**「闪烁 ≠ 工作」是窗口语义之外的事实。**

### 9.2 与 D1 是同一条原则

| 来源 | 纯 shell | agent TUI |
| --- | --- | --- |
| 前台进程组 | 有信息 | 无信息（CLI 永远占着前台） |
| 字节活动 | 有信息（真输出停了 = 空闲） | **无信息**（光标闪烁持续输出） |

上一轮已经用「作用域门控」处理了第一行。这一轮用同一条规则处理第二行：
**`Activity` 只对纯 shell 生效。**

### 9.3 落点（改动很小）

`OutputActivity` 新增一个构造期标志（字节是否构成证据），`poll` 的字节推断整段受它控制：

```rust
pub(crate) fn new(channel: Option<&'static StatusChannel>, bytes_carry_evidence: bool) -> Self

// poll 内
if self.bytes_carry_evidence && self.cli.as_ref().is_none_or(|c| !c.has_reported()) {
    // 原有 apply_activity / revoke_activity
}
```

`observe()` **不变** —— 它还要喂 CLI 状态扫描器（codex 的 OSC 7501），那条腿与字节推断无关。

两个构造点：`terminal/services.rs`（Local/WSL）与 `terminal/remote.rs`（SSH），
都传 `is_plain_shell()`。

### 9.4 D4：pi 的开工腿（D3 的前提，必须同批）

`neeko-pi-status.ts` 注册了 `agent_start` 但只做本地记账（`turnOpen = true`），**不发网络**。
于是 pi 一个回合进行中零上报 —— 关掉字节推断后，整个回合会显示未知。

修法：`agent_start` 补发 `turn_started`。于是：

| 时刻 | 来源 | 状态 |
| --- | --- | --- |
| 用户提交 → agent 开工 | Hook `turn_started`(4) | `running` |
| 回合结束 | Hook `turn_completed`(4) | `ready`（rank 1 的活动推不动它） |
| 恢复后停在提示符、本会话从未开工 | 无来源 | `unverified`（诚实，不是假的 running） |

模板是被 `include_str!` 内嵌并由 install 写入用户目录的，管理标记含内容哈希 ——
改模板即触发重装，不需要额外版本号。

### 9.5 为什么不是「按字节速率过滤闪烁」

诱人但错：闪烁 10 B/900ms，慢速 agent 输出也可能几十 B/s。用阈值区分二者是把
「什么算工作」编码成一个魔数，而它会在下一次换 CLI / 换主题 / 换 TUI 时失效。
我们已经在 `RUNNING_WINDOW` 上学过一次「魔数当语义」的代价。

### 9.6 代价（要说清楚）

没装 hooks 的 agent 会话会显示「未知」而不是「运行中」。
这是诚实的方向：现在的「运行中」是拿一个闪烁光标编出来的，而本域整个任务序列
就是为了消灭这类编造。`unverified` 的 tooltip 已经给出路：「装 hooks 后可改善」。
