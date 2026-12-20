# 实施计划：前端 Debug Operation 入口切换

## 实施顺序

1. 新增 operation adapter/accepted attempt 类型，补 request mapping 和 API contract tests。
2. 将 `attemptsById` projection 与 hydration 从 console slice 整理到 session/operation projection 模块。
3. native/config/Java 三类入口创建统一 DebugRequest，并调用 `debugStart`；旧 DAP launch 作为 compatibility executor 只保留在 adapter 内。
4. DebugPanel Rerun 改为基于 session 对应 requestId 调用 `debugRetry`；移除 closure replay 注册和 `DebugLaunchIntent.recipe` 的临时兼容路径。
5. Java 保持 JDTLS provider 逻辑不变，仅把 requestId/attemptId 作为 metadata 绑定到 session。
6. `loadConfigs` 不再承担 attempt hydration；项目 Debug 面板显式调用 `debugListAttempts`。
7. 添加跨入口 contract tests：request payload、workspace fail-closed、attempt event projection、rerun command、Java 三态。
8. 最后统一运行格式化、受影响测试、Rust tests、`pnpm check:quick`。

## 验收

- 所有生产 Debug 入口都有 requestId/submissionKey/workspace identity。
- Rerun 主路径调用 `debugRetry`，不构造或调用 closure。
- attempt projection 不推断 session liveness。
- Java 行为保持不变。
- 旧 compatibility executor 无生产直接调用后删除。
