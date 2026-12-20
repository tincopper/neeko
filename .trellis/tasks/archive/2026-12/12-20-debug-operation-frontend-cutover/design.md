# 前端 Debug Operation 入口切换设计

## 目标

前端只构造语义 DebugRequest、选择 session 和展示后端快照；backend operation API 负责 attempt identity 和 native build/session 事实。迁移期保留旧 DAP API 作为 fallback，但生产 native/config/Java 入口逐步切到 operation adapter。

## 边界

```text
UI entry
  → DebugRequest mapping
  → debugApi.debugStart/debugRetry
  → attemptsById projection (dap-attempt)
  → existing DAP session events / session projection
```

- `DebugRunRequest` 是用户意图；不含 `program`、build command 或闭包。
- attempt projection 是 backend snapshot cache，不推断 session liveness。
- `selectedSessionIdByProject`、panel state、source reveal 属于 UI view plane。
- 语言 discovery 和 target mapping 留在 `languages/`/runner。

## 迁移策略

1. 统一 `requestOf(target, ctx, submissionKey, label)`，保证 workspace/source identity 一次派生。
2. 新增 operation adapter：调用 `debugStart`，记录 accepted attempt id；后续状态只由 `dap-attempt` 事件更新。
3. native 入口先保留旧 build/DAP launch 作为 compatibility executor，但把 request/attempt identity 绑定到 session record。
4. DebugPanel Rerun 优先 `debugRetry(requestId)`；旧 recipe replay 只作为 operation unavailable 的显式 fallback，迁移完成后删除。
5. config/Java 入口分别创建 config/java request；Java JDTLS 行为继续由 Java domain owner 执行。
6. hydration 在 `loadConfigs` 以外独立提供 `debugListAttempts(projectId)`，避免配置加载承担 attempt 事实恢复。

## 领域契约

```ts
interface DebugOperationAdapter {
  start(request: DebugRequest): Promise<AcceptedAttempt>;
  retry(requestId: string): Promise<AcceptedAttempt>;
  cancel(attemptId: string): Promise<DebugAttemptDto>;
  hydrate(projectId: string): Promise<DebugAttemptDto[]>;
}
```

`attemptsById` 只接受 `DebugAttemptDto` 快照和 `dap-attempt` 事件；session `status` 仍来自 `dap-session-status` / `dap-event`。

## 测试

- request mapping：native/config/Java 都没有 resolved program。
- operation API wrapper：命令 payload 与 Rust camelCase contract 对齐。
- event projection：started/updated/retried/cancelled 更新同一 attempt，不创建 session 假象。
- Rerun：调用 debug_retry(requestId)，不调用 replay closure。
- workspace switch：request workspace 不匹配时 fail closed。
- Java：operation identity 增加不改变 JDTLS warming/unavailable/session 三态。
