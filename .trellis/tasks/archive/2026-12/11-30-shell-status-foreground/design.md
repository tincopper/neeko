# 纯 shell 状态：前台进程组判据（技术设计）

> 前置任务 `11-30-session-state-evidence` 已落地（证据 + 仲裁）。
> 本文只换纯 shell 的**来源**，不动仲裁与词表。

## 1. 结论先行：这是查询，不是推断

我们是 PTY master。`tcgetpgrp(master_fd)` 返回前台进程组 id。与 shell 自己的 pid 比较：

```
fg_pgrp == shell_pid   ⇒ 前台是 shell 自己 ⇒ 没有命令在跑  ⇒ Ready
fg_pgrp != shell_pid   ⇒ 前台是别的进程   ⇒ 命令在跑        ⇒ Running
```

实测时间线（`/tmp/osc133probe/pgrp_timeline.py`，真实 pty，连续采样）：

```
  [ 0.00s] 空闲   fg=6508(shell) idle=True
>> 写入 sleep 3
  [ 0.07s] sleep  fg=6525        idle=False    ← 70ms 内看到
  [ 3.04s] sleep  fg=6508(shell) idle=True     ← 结束那一刻看到
>> 写入 exit
  [ 0.05s] exit   fg=0           idle=False    ← 进程没了
```

**这不是推断**：OS 的进程表就是事实。它不依赖 shell 配合、不依赖版本、不依赖输出。

### 1.1 为什么这比 OSC 133 好

原方案（注入 shim 让 shell 发 133）被本判据取代：

| | 前台进程组 | OSC 133 注入 |
| --- | --- | --- |
| 覆盖 shell | **全部** | zsh / bash 4.4+ / fish |
| 改用户环境 | **否** | 是 |
| P0 风险（终端搞坏） | **无** | 有 |
| 答"在跑吗" / "跑完了吗" | 都行 | 都行 |
| 拿 exit code | 不行 | 能 |

exit code 不是状态（PRD 非目标），所以 133 降为后续可选增量。

### 1.2 与 herdr 的对照

`herdr` 的主判据正是前台进程组（`platform::foreground_process_group_id`，
Linux 读 `/proc/<pid>/stat` 的 `tpgid`、macOS 用 `libc::proc_bsdinfo`；也有
`tcgetpgrp(fd)` 变体）。它对纯 shell 返回 `AgentState::Unknown` —— 不假装知道。

herdr 的 133 只喂 `ghostty-vt` 做单元格语义标记（哪些格是 prompt / 输入 / 输出），
**不参与状态判定**。这条印证了"133 不是判状态的主路"。

**与 herdr 的一处不同**：它对纯 shell 直接放弃（`Unknown`），我们用它把纯 shell
推到 `Ready` / `Running`。理由是 Neeko 的纯 shell 会话就是用户在用的东西，不是"未知程序"。

## 2. 落点

| 层 | 改动 |
| --- | --- |
| 新模块 `common/terminal/foreground/` | `ForegroundProbe`：`is_shell_in_foreground(&self) -> Option<bool>` |
| `platform/foreground/`（红线 10） | Unix 实现（`tcgetpgrp`）+ 非 Unix 存根（`None`） |
| `terminal/services.rs::spawn_watcher_thread` | tick 里加一次探测，映射成信号 |
| `wiring/pty.rs` | 新增 `ProbeOutcome` → `Option<Signal>` 的纯映射（可直测） |

### 2.1 为什么放 `platform/`

`tcgetpgrp` 是 Unix 专有；Windows ConPTY 没有前台进程组概念。按红线 10，平台差异必须落
`platform/<theme>/`，通用模块只依赖 trait/函数签名：

```rust
// platform/foreground/mod.rs —— 唯一入口，业务码零 #[cfg]
pub fn shell_is_in_foreground(master_fd: RawFd, shell_pid: u32) -> Option<bool>;
```

非 Unix 的 `default.rs` 直接返回 `None`（= 不知道），调用方据此退回窗口。**不做部分支持**
（Windows 上没有可信的等价物，硬凑会造出比 `Unknown` 更坏的结论）。

### 2.2 采样：复用 watcher tick

`spawn_watcher_thread` 今天已经 100ms 轮询一次 `child.try_wait()`。在同一次循环里加一次
`tcgetpgrp` —— 一次系统调用、无分配，**不新开线程**（PRD R2）。

```rust
// 与既有 activity.poll 并列，顺序无关（两者都写 rank ≤3 的观察）
if let Some(registry) = live_sessions.as_deref() {
    if let Some(signal) = foreground::signal_of(probe.is_shell_in_foreground()) {
        registry.apply(&watch_id, signal);   // Source::Cli
    }
}
```

`registry.apply` 已是幂等（状态未变 ⇒ 不 bump、不 emit），所以 100ms tick 不会变成 IPC 风暴。

### 2.3 与 `RUNNING_WINDOW` 的关系（承重）

两条判据同时存在时，必须说清谁管什么：

| 判据 | 说什么 | 来源 | 何时可用 |
| --- | --- | --- | --- |
| 前台进程组 | 命令在跑 / 不在跑 | `Cli`(3) | Unix 且查询成功 |
| 静默窗口 | 刚刚有输出 / 证据过期 | `Activity`(1) | 所有 PTY |

rank 决定仲裁：**只要前台判据给了 `Ready`（rank 3），窗口的 `Running`（rank 1）就赢不了**。
反过来，前台判据说 `Running` 时窗口撤诉也拉不回 `Unverified`（rank 3 仍在）。

于是：
- **前台判据可用** ⇒ 窗口完全无关（它永远输）；
- **前台判据不可用** ⇒ 窗口是唯一来源，行为等于今天。

这就是 R3「不可用即退回」的机制形式 —— 不需要开关判断，靠 rank 自然分流。

## 3. 信号映射（纯函数，可直测）

```rust
pub const fn signal_of(probe: Option<bool>) -> Option<Signal> {
    match probe {
        Some(true)  => Some(Signal::TurnFinished),  // 前台是 shell ⇒ 空闲
        Some(false) => Some(Signal::TurnStarted),   // 前台是别人 ⇒ 在跑
        None        => None,                        // 不知道 ⇒ 不发信号
    }
}
```

`None` 必须是 `None`，不是 `Some(TurnFinished)`。把"不知道"映射成"空闲"就是
`11-30-session-state-evidence` 里那个 bug 的同一个形状。

## 4. 风险与缓解

| 风险 | 缓解 |
| --- | --- |
| **短命令漏判**（100ms tick 之间的 `ls`） | 后果只是"没看到它在跑"，状态停在 `Ready` —— **不比今天差**（今天同样看不到）。真机若发现明显问题，再考虑读泵里打点（`observe()` 时顺手探测），但那会把系统调用放进热路径，先不做 |
| `cmd &` 后台任务 | 前台仍是 shell ⇒ `Ready`。这是**正确**语义：后台任务不算"前台在跑" |
| 前台进程组查询在 SSH/WSL 上无意义 | PRD R4：本期只做 Local；WSL/SSH 的 `master_fd` 语义不同，明确不接 |
| 管道 `a \| b` | 前台是两个进程的组，`!= shell_pid` ⇒ `Running`。正确 |
| 子 shell `( sleep 5 )` | 前台是子 shell，`!= shell_pid` ⇒ `Running`。正确 |
| 退出瞬间 `fg_pgrp = 0` | `tcgetpgrp` 返回 `-1`/`0` ⇒ `None` ⇒ 不发信号；退出路径由既有的 `exit_and_notify` 处理，不冲突 |
| 采样与 `child.try_wait()` 的顺序 | 先查退出再查前台：进程已死时前台查询结果无意义，跳过 |

## 5. 明确不做

- **不注入 shell shim**（原方案作废，见 §1.1）。
- **不给 Windows 做部分支持**（§2.1）。
- **不在 PTY 读泵热路径里加系统调用**（§4 第一条）。
- **不把 exit code 当状态**（PRD 非目标）。
- **不改 `RUNNING_WINDOW`**：它仍然是"前台判据不可用"时的兜底，语义不变。

## 6. 迁移与验证

| 步 | 内容 | 验证 |
| --- | --- | --- |
| S1 | `platform/foreground/`：Unix 实现 + 非 Unix 存根 | 单测：真实 fork 一个子进程组，断言前台判定（参考既有 `process_reaper` 的 fork 夹具范式） |
| S2 | `signal_of` 纯映射 + `None` 语义 | 单测：三档 |
| S3 | watcher tick 接线 | 真机：`sleep 5` 全程 Running、结束立刻 Ready |
| S4 | 不可用退回 | 用例：`probe = None` ⇒ 不发信号，行为等于今天 |
| S5 | 日志（R5） | 真机：日志出现 shell pid + 探测结果 |

## 7. 待确认

- `tcgetpgrp` 在 **WSL** 下的行为（`master_fd` 是宿主侧 fd，前台组属于远端会话）——
  本期不接，但需要一条明确的"不接"判据，避免以后误接。
- 是否需要在**会话创建时**立刻探一次（而不是等第一个 100ms tick）：影响"打开终端到第一次
  显示状态"的延迟。当前倾向不探（创建时还没有命令，`Unverified` 是诚实的），真机再定。
