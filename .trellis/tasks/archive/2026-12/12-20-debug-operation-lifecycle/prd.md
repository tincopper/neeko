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

- `debug_start` / `debug_retry` return `AcceptedAttempt` after admission. `DebugOperationService` owns attempt state, runtime cancellation, provider composition and background driving; `DapManager` retains session/breakpoint ownership and forwards compatibility calls.
- Attempt transitions emit `dap-attempt` snapshots for intermediate and terminal states. Retry broadcasts the superseded attempt's `Cancelled` snapshot before the new retry acknowledgement.
- `DebugRequest` remains the wire tagged union. The dispatcher narrows it to `NativeDebugRequest`, `JavaDebugRequest`, or `ConfigDebugRequest`; native providers only consume the native request type.
- Native, config and Java drivers live in separate modules and share transition/event/failure helpers. Java's dedicated command continues to return `JavaDebugStartResponse { outcome, attempt }`.
- Frontend attempt projection is split into reducer, session binding and UI effects. Live events, hydration and Java responses enter through the same revision-aware projection.
- Legacy direct launch APIs were removed. The command-driven script build remains active for language preflight flows; background native operations use provider-generated argv builds.
- Multi-window: `TauriEventSink` broadcasts one event stream; late windows converge from `debug_list_attempts` / `dap_list_sessions` snapshots.
- Verification (2026-12-20): after the structural follow-up, targeted frontend operation tests passed (83 tests), `cargo test dap::` passed (198 passed, 1 ignored), and `pnpm check:quick` passed.
