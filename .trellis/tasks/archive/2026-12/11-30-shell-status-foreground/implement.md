# 实施计划：纯 shell 状态 · 前台进程组判据

> 依赖 `design.md`。每步可独立验证；S3 之后任何问题都能靠"退回窗口"止血（不新增开关）。
>
> **事后标注（2026-12，任务 `12-01-session-state-level-vs-edge`）**：本计划**漏了 PRD R4 的
> 「只对纯 shell 生效」门控** —— 全篇没有一步提到 `is_plain_shell()`，S3 的 tick 接线因此
> 对 agent 终端也生效。agent 终端里 CLI 永远占着前台 ⇒ 探测恒 `TurnStarted` ⇒ 会话被钉在
> `Running`，且每 100ms 翻一轮把 hook 的 `Ready` 抹掉（两个缺陷叠加，真机表现为「agent
> 答完一轮仍显示运行中」）。修法与契约见 `.trellis/spec/backend/live-sessions-state.md` §11
> 「生产者契约：边沿 vs 电平」。本文件是记录不是代码，步骤按原样保留。

## 前置检查

- [ ] `cargo test --lib live_sessions` 绿（基线 172 条）
- [ ] 确认 `PtyHandle.child.process_id()` 可用（portable-pty 的 `Child` trait）
- [ ] 确认 `master_fd` 在 `spawn_watcher_thread` 可见（今天只在 `spawn_reader_thread` 传了它）

## S1 `platform/foreground/`（Unix 实现 + 存根）

- [ ] `platform/foreground/mod.rs`：唯一入口 `shell_is_in_foreground(master_fd, shell_pid) -> Option<bool>`
- [ ] `platform/foreground/unix.rs`：`libc::tcgetpgrp(fd)`；`<= 0` ⇒ `None`
- [ ] `platform/foreground/default.rs`：恒 `None`（非 Unix）
- [ ] 用例（`tempdir`/fork 夹具，参考 `terminal::process_reaper::tests` 范式）：
  - 真实 fork 一个子进程组并置于前台 ⇒ `Some(false)`
  - 前台回到父进程组 ⇒ `Some(true)`
  - 无效 fd ⇒ `None`

**验证**：`cargo test --lib platform::foreground` 全绿，未接线。

## S2 纯映射 `signal_of`

- [ ] `wiring/pty.rs`：`signal_of(Option<bool>) -> Option<Signal>`
- [ ] 用例：`Some(true)` ⇒ `TurnFinished`、`Some(false)` ⇒ `TurnStarted`、`None` ⇒ **`None`**
      （这条是承重的：把"不知道"映射成"空闲"就是旧 bug 的同一形状）

## S3 watcher tick 接线

- [ ] `spawn_watcher_thread` 增加 `master_fd` 与 `shell_pid` 参数（`process_id()`）
- [ ] tick 顺序：**先查退出，再查前台**（进程已死时前台无意义）
- [ ] 命中 ⇒ `registry.apply(&watch_id, signal)`（`Source::Cli`）
- [ ] 日志一条（R5）：会话 id + shell pid + 探测结果（只在结果变化时打，避免刷屏）

**验证（真机，必须做）**：
- zsh：`sleep 5` ⇒ 全程 `Running`；结束**立刻** `Ready`（不是 2s 后）
- zsh：`sleep 5` 后立刻 `ls` ⇒ 不出现 `Ready` 闪烁
- `cmd &` ⇒ `Ready`（后台不算前台在跑）
- 打开终端到首次显示：不要求（design §7 待确认项）

## S4 不可用退回

- [ ] 用例：`signal_of(None)` ⇒ 不发信号 ⇒ 状态仍由窗口决定（行为等于今天）
- [ ] 用例：非 Unix 平台（`cfg` 分支）恒 `None`

**验证**：`cargo test --lib live_sessions` 绿。

## S5 收尾

- [ ] spec：`.trellis/spec/backend/live-sessions-state.md` 增一节
      「纯 shell 的来源：前台进程组」，含实测时间线与"为什么不用 133"
- [ ] spec：`platform` 相关文档补一条「前台进程组是平台差异，落 `platform/foreground/`」
- [ ] 更新 `11-30-session-state-evidence/design.md` §11 的后续指针
- [ ] **不主动提交**（用户要求）

## 回滚点

| 步 | 回滚方式 |
| --- | --- |
| S1/S2 | 删模块（未接线） |
| S3 | 去掉 tick 里的调用（窗口仍在，行为等于今天） |
| S4 | — |

**注意**：本方案**没有开关**。理由是它不碰用户环境、失败即退回，且 rank 决定它只会在
可用时生效。若真机发现它比窗口更坏，回滚就是删掉那一行调用 —— 比开关更直接。
