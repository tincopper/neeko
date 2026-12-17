# T8 Implement

1. 后端 drain.rs：MULTIPLEX_NOTIFY/EPOCH、wait_drain_multi、encode、测试；manager/remote drain_handle；
   router/commands/lib 接线。
2. 前端 terminalApi：`drainTerminalWaitMulti` / `wakeTerminalDrainMultiplex`；新增 terminalDrainMultiplex 模块 + 单测；
   TerminalViewBase 切到 `createTerminalDrainTransportScheduler`；tests mock 更新为 multi 命令。
3. terminalWritePipeline 串行切片重写 + 单测。
4. 验证：terminal 测试套件 + `cargo test common::terminal::drain` + `pnpm check:quick`。
