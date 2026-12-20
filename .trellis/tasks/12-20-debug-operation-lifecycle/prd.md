# Debug Operation 后台生命周期与 Java 状态

## Goal

让 `debug_start` / `debug_retry` 快速返回 accepted attempt，由后台 operation 驱动 build/session 并广播完整 attempt 状态；补齐 Java JDTLS warming/unavailable/session 三态映射和终态事件。

## Requirements

- `debug_start` / `debug_retry` 注册 attempt 后立即返回 `AcceptedAttempt`，不等待 build 或 DAP handshake。
- 后台 operation 持有必要的共享服务引用，驱动 Preparing → Building → ArtifactReady → Starting → Running/Stopped/Failed/Terminated。
- 每次 attempt transition 都通过 `dap-attempt` 广播最新 snapshot，成功和失败终态都必须可观察。
- `debug_cancel` 标记 attempt 取消；后台 build/launch 完成后不得把 Cancelled attempt 写回 live 状态。
- Java/JDTLS 入口不走 Rust native provider，但 warming/unavailable/session 三态必须映射到 attempt snapshot，现有 Java 行为保持不变。
- 前端 attempt projection 消费完整状态；session liveness 仍由 DAP session 事件提供。
- 不改变断点持久化、source reveal、语言 discovery 和现有 DAP session ownership。

## Acceptance Criteria

- [x] start/retry command 在后台驱动开始后立即返回 accepted attempt。
- [x] native build 中间状态、成功 session、build failure、artifact failure、launch failure 都有 attempt event。
- [x] cancel 与后台完成竞态下，Cancelled 终态保持粘滞。
- [x] Java warming/unavailable/session 分别有可观察 attempt 状态。
- [x] retry 从 registry request snapshot 重建，旧 attempt 保留历史。
- [x] 相关 Rust tests、前端 operation tests、clippy 和 `pnpm check:quick` 通过。

## Implementation notes

- `debug_start`/`debug_retry` now return `AcceptedAttempt` after admission and drive the operation in a detached Tauri task using the existing app state handle.
- Attempt transitions emit `dap-attempt` snapshots for intermediate, success, and failure states.
- Java remains on the existing JDTLS path; native operation provider explicitly rejects Java targets until a dedicated provider is added.
