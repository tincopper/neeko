# 纯 shell 会话状态：问 OS「前台是谁」，而不是猜

> 前置任务：`11-30-session-state-evidence`（证据 + 仲裁模型，已落地）。
> 本任务只换**纯 shell 的来源**，不动仲裁与词表。

## 动机：纯 shell 今天只能靠猜

`11-30-session-state-evidence` 把状态来源收敛成「观察 + 仲裁」，但纯 shell（`agent_id = None`）
至今**没有任何来源能说「命令跑完了」**：没 hook、没 OSC 7501，也读不出 prompt（那要 VT 屏幕
模型，明确不做）。于是只剩一条路：

```rust
// wiring/pty.rs —— 2s 静默 ⇒ 撤诉 ⇒ Unverified
if quiet >= RUNNING_WINDOW { revoke_activity() } else { apply_activity() }
```

三个后果都是结构性的，不是调参能修的：

| # | 后果 | 说明 |
| --- | --- | --- |
| 1 | 命令结束后最多 2 秒仍在「运行中」 | 窗口是"证据能有多旧"，不是"完成了没有" |
| 2 | 长时间安静的命令显示「未知」 | `sleep 30` / `npm install` 解析依赖时，我们真的不知道 |
| 3 | **`ready` 对纯 shell 不可达** | 只有来源能宣告空闲；shell 空闲时我们只能说「不知道」 |

第 3 条最要命：坐在 prompt 上等输入的空 shell，与正在跑静默命令的 shell，在模型里是
**同一个状态**（`unverified`）。这是模型的诚实，但**不是事实**——事实是 OS 知道答案。

## 关键事实（已实测，2026-11-30）

我们是 PTY master。`tcgetpgrp(master_fd)` 直接告诉我们**前台进程组**是谁：

```
空闲      fg=6508(shell)  idle=True
sleep 开始 fg=6525         idle=False   ← 70ms 内
sleep 结束 fg=6508(shell)  idle=True    ← 精确到结束那一刻
```

实测脚本 `/tmp/osc133probe/pgrp_timeline.py`（真实 pty，连续采样）。这条判据：

- **不需要 shell 配合**（任何 shell、任何版本，含 bash 3.2 / nushell / 自定义）；
- **不需要改用户配置**（零注入）；
- **不是推断**——OS 的进程表就是事实；
- **不受静默影响**：`sleep 30` 全程 `Running`，不需要任何输出。

### 与 herdr 的对照（2026-11-30 查阅 `herdr` 源码）

herdr 是同类工具，它的**主判据正是前台进程组**（`foreground_process_group_id` /
`tcgetpgrp`），屏幕规则（每 CLI 一份 TOML manifest）是次判据。它对纯 shell 返回
`AgentState::Unknown` —— 它不假装知道纯 shell 在跑什么。

herdr 里 OSC 133 只喂给 `ghostty-vt` 做**单元格语义标记**（哪些格是 prompt / 输入 / 输出），
**不参与状态判定**。这印证了一个判断：133 不是判状态的主路。

## 目标

| # | 目标 |
| --- | --- |
| G1 | 纯 shell 的「有没有命令在跑」由 **OS 前台进程组**回答，不再由静默窗口推断 |
| G2 | 纯 shell 空闲时到 **`ready`**，命令在跑时 `running`——两者都不再是 `unverified` |
| G3 | **不碰用户 shell 配置**（零注入），因此没有"把终端搞坏"的风险面 |
| G4 | 判据不可用时（Windows / 查询失败）**退回今天的行为**（2s 窗口），不新增错误态 |

## 非目标

- 不改仲裁（`evidence::arbitrate`）与词表（`SessionState`）。
- 不引入 VT 模拟器，不解析屏幕文本。
- 不用本判据取代 agent 会话的 hook / OSC 7501（那是更高 rank 的事实）。
- **不把 exit code 当状态**：`false` / `grep` 无匹配 / `git diff --quiet` 返回非零是
  **命令的结果**，不是会话失败。`SessionState::Failed` 只表示会话本身坏了。

## 需求

### R1. 判据与映射

| OS 事实 | 含义 | 信号 |
| --- | --- | --- |
| `tcgetpgrp(master) == shell_pid` | 前台是 shell 自己 ⇒ 没有命令在跑 | `TurnFinished`（来源 `Cli`） |
| `tcgetpgrp(master) != shell_pid` | 前台是别的进程 ⇒ 命令在跑 | `TurnStarted`（来源 `Cli`） |
| 查询失败 / 平台不支持 | 不知道 | **不发信号**（退回窗口） |

来源用 `Source::Cli`（rank 3）：这是 OS 说的事实，与 shell / CLI 自报同档，低于 hook。
所以「有 hook 的会话终端形态完全不参与判定」这条约束自动成立，**不需要特例**。

### R2. 采样时机与成本

判据必须**便宜到可以轮询**，且不能引入新的高频线程：

- 复用**已有的 watcher tick**（今天 100ms 一次，已在跑），不新开线程；
- `tcgetpgrp` 是一次系统调用，无分配；
- 状态未变时不 bump、不 emit（沿用 `Registry` 的既有语义）。

### R3. 不可用即退回

以下情况必须等价于"没有这条判据"，行为等于今天：

- 非 Unix 平台（Windows ConPTY 无前台进程组概念）；
- `tcgetpgrp` 返回错误 / `-1`；
- 会话不是终端（chat）。

判据：**不得出现新的错误态或可见故障**。

### R4. 作用范围

- **本期只做 Local**。WSL / SSH 的前台进程组在远端，需要远端查询通道，单独评估。
- 只对**纯 shell**（`agent_id = None`）生效。agent 终端有自己的来源，不参与。

### R5. 可观测性

「这条会话的判据生效了吗」必须是可查的事实：

- 日志一条：会话 id + shell pid + 是否拿到前台进程组；
- 用户报告"状态不对"时，能立刻回答"判据有没有生效"。

## 与 OSC 133 的关系（重要）

**133 从主路径降为可选增量。** 原方案（注入 shim 让 shell 发 133）被本判据取代，因为：

| | 前台进程组 | OSC 133 注入 |
| --- | --- | --- |
| 覆盖 shell | 全部 | zsh / bash 4.4+ / fish（bash 3.2 不支持） |
| 需要改用户环境 | **否** | 是（`ZDOTDIR` / `--rcfile` shim） |
| P0 风险（把终端搞坏） | **无** | 有 |
| 能回答"在跑吗" | 是 | 是 |
| 能回答"跑完了吗" | 是（前台回到 shell 即结束） | 是 |
| 能拿到 exit code | 否 | 是 |

结论：**状态判定用前台进程组**。exit code 只服务排障，不是状态，因此 133 降为后续可选增量
（若做，只为了"命令失败了"这类提示，且那时它仍不参与 `SessionState`）。

## 验收

- [ ] 纯 shell 空闲 ⇒ `ready`（不是 `unverified`）
- [ ] `sleep 5` 期间 ⇒ `running` 全程，**不掉到 unknown**
- [ ] `sleep 5` 结束 ⇒ **立刻** `ready`（不是 2s 后）
- [ ] 命令切换（`sleep 5` 后立刻 `ls`）⇒ 不出现 `ready` 中间态闪烁（若出现，说明采样太稀，见 R2）
- [ ] 非 Unix / 查询失败 ⇒ 行为与今天逐字相同
- [ ] agent 会话（有 hook）状态**不变**
- [ ] 无新增线程、无新增 IPC 事件频率

## 风险

| 风险 | 说明 | 缓解 |
| --- | --- | --- |
| 采样太稀 ⇒ 短命令漏判 | 100ms tick 之间的 `ls`（10ms）可能整个被跳过 | 漏判的后果只是"没看到它在跑"，状态仍停在 `ready`——**不比今天差**（今天同样看不到）。若真机发现明显闪烁，再考虑读泵里顺手打点 |
| 前台进程组在管道/后台任务下语义 | `cmd &` 前台仍是 shell | 这是**正确**语义：后台任务不算"前台在跑" |
| 与既有 `RUNNING_WINDOW` 并存 | 两条判据同时发 `TurnStarted` | 同一轮同来源只留最新一条（`evidence::record`），且都在 rank 3/1；窗口撤诉在有 Cli 观察时不该再拉回 `Unverified` |
| Windows 无此概念 | ConPTY 不暴露前台进程组 | R3：退回窗口，不做部分支持 |
