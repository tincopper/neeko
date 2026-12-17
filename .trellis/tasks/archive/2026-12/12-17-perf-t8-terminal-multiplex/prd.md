# T8 终端 drain 多路复用 + 写入切片让出

> 父任务：`.trellis/tasks/12-16-perf-main-thread-audit`（T6 终端流水线后续优化）
> 用户确认：优化 T6 建议中的第 1 项（多会话合并单条 long-poll）与第 2 项（chunk 串行切片让出）。

## Goal

1. 可见终端数 N 时，前端挂起的 `terminal_drain_wait` 请求从 N 条降为 **1 条**（多路复用二进制帧），
   并保留 pause / 背压排除 / closed 通知语义；`wait_live_sessions` 自身已是单条，不耦合跨域合并。
2. 终端写入从「一次 chunk 拆 64KB 后全部同步塞给 xterm 解析队列」改为**串行切片 + 回调间让出宏任务**，
   主线程输入/渲染事件可在切片间调度；`pendingWrites` 统计在途+队列切片，背压门闸更准确。

## Requirements

- R1 后端：`terminal_drain_wait_multi(session_ids, timeout_ms)` → 二进制帧
  `[u32 id_len][id utf8][u32 data_len|0xFFFFFFFF(closed)][data]`（小端）；任何请求 drain 的
  push/close 唤醒；`terminal_drain_multi_wake` 递增 epoch 让挂起请求立即空返回（请求集变更时重启）；
  会话缺失在响应中返回 closed 帧而不是整条报错。Local/SSH 混合会话由 router 按 owner 解析。
- R2 前端：`terminalDrainMultiplex` 全局单循环 + consumer registry；`TerminalViewBase` 改用它
  （`VITE_TERMINAL_DRAIN_POLL=1` 仍回退旧 100ms 轮询）；pause/resume、pendingWrites 达上限剔除、
  onWriteDigested 恢复、closed 帧剔除；新注册/恢复触发 wake 立即重建请求集合。
- R3 写入流水线：`terminalWritePipeline` 队列 + 单切片串行 `term.write`，回调后
  `setTimeout(0)` 让出再发下一片；`pendingWrites` = 在途 + 队列切片；stall 哨兵/dispose 语义保持。
- R4 测试：后端 drain 多路单测（多会话任一唤醒、closed 报告、超时空返回、wake 提前返回、帧编码布局）；
  前端 multiplex 单测（合并请求、wake 重启、pause、closed 帧、背压恢复）+ pipeline 串行切片单测；
  既有 terminal 测试更新到 `terminal_drain_wait_multi` 并通过。

## Acceptance Criteria

- [x] 后端 `terminal_drain_wait_multi` / `terminal_drain_multi_wake` 注册且 `common::terminal::drain` 22 条单测通过
- [x] 前端多路复用模块：N 个会话仅 1 条挂起请求（单测 + 既有 TerminalAttach/attach/initialPrompt 测试更新通过）
- [x] 写入流水线串行切片让出 + 背压计数（单测 2 条通过）
- [x] `pnpm check:quick` 通过

## Implementation Notes (2026-12-17)

- 后端文件：`common/terminal/drain.rs`（MULTIPLEX_NOTIFY / MULTIPLEX_EPOCH / wait_drain_multi / encode_multi_drain_frames）、
  `terminal/manager.rs`/`remote.rs` 暴露 `drain_handle`、`terminal/router.rs` `drain_wait_multi`、
  `terminal/commands.rs` 两个命令、`lib.rs` 注册。
- 前端文件：`terminal/api/terminalApi.ts`（`drainTerminalWaitMulti` / `wakeTerminalDrainMultiplex`）、
  `terminal/api/terminalDrainMultiplex.ts`（全局单循环 + consumer registry）、
  `TerminalViewBase.tsx` 切到 `createTerminalDrainTransportScheduler`（保持 pause/resume/detach 语义）、
  `terminalWritePipeline.ts`（T8 串行切片重写）。
- `taskRunner` 保持原 per-process long-poll（任务进程 drain 独立，不跨终端路由；通常 0-1 条，未纳入本次终端多路）。
- `wait_live_sessions` 仍是独立 1 条 long-poll（与终端 drain 同属 O(1)，不跨域合并协议）。
