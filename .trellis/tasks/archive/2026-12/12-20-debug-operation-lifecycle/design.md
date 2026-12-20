# Debug Operation 生命周期设计

## 当前问题

`debug_start` / `debug_retry` 当前在 Tauri command 内同步等待整个 orchestrator，导致 IPC latency 绑定 build/DAP handshake；attempt event 的中间/终态状态也无法作为稳定操作流。

## 目标

```text
debug_start(request)
  -> register attempt
  -> emit Started
  -> spawn detached operation task
  -> return AcceptedAttempt

operation task
  -> transition + emit Preparing/Building/ArtifactReady/Starting
  -> launch session
  -> transition + emit Running/Failed
```

## 共享服务生命周期

`AppStateWrapper` 不是 Clone，不能把完整 state 复制进后台 task。新增 `DebugOperationService` 作为 app state 中的 `Arc` 共享服务，内部持有：

- `Arc<AttemptRegistry>`
- `Arc<DebugOrchestrator>`
- 需要时以 `&AppStateWrapper` 解析 workspace/项目事实的 operation entry（由 app runtime 持有 state，后台 task 只持有受控 Arc collaborators）。

在迁移期可先让 `DebugOrchestrator` 接收 `Arc<DebugOperationDeps>`，其中 deps 只包含 build/session 所需的 cloneable manager handles；不复制 session registry。

## 状态/事件

新增 `transition_and_emit(attempt_id, event)`：

- registry transition 成功后立即调用 sink.attempt_event；
- Started/Retried 是 command admission 事件；Updated 统一表示中间/成功/失败 snapshot；
- terminal snapshot（Failed/Cancelled/Terminated）必发；
- 终态由 state machine 粘滞保护。

## Cancel

- cancel 立即 transition Cancelled + emit；
- operation task 每个 await 前后检查 attempt 是否 terminal/cancelled；
- 已取消 attempt 禁止进入 ArtifactReady/Starting/Running；
- build process 的真正中止作为后续 executor cancellation 扩展，P1 先保证状态不复活。

## Java

Java 不走 native provider。现有 `debug_java_start` 继续由 Java frontend chain 调用；Java operation metadata 绑定 request/attempt 后：

- session → `Running`/`Stopped` attempt + sessionId；
- warming → `preparing`/`failed` 取稳定 code `java_backend_warming`，不创建 session；
- unavailable → `failed` + remediation message，不创建 session。

不在本阶段把 JDTLS 能力探测或 Java build logic 复制进 Rust native provider。

## 测试

- command returns AcceptedAttempt before deferred build resolves；
- background transition emits ordered snapshots；
- success/failure terminal events；
- cancel-before-build-completion remains Cancelled；
- Java three-state mapping；
- no live session is created for warming/unavailable。
