# 实施计划：Debug Operation 后台生命周期与 Java 状态

## 实施顺序

1. 在 `AttemptRegistry` 增加 `get/request/state` 读取和 `transition_and_emit` 所需的稳定 helper；确认所有 transition 事件都有 snapshot sink。
2. 新增 cloneable operation dependency/service seam，避免 command 复制 `AppStateWrapper`；保留现有 DapManager/session ownership。
3. 修改 `debug_start/debug_retry`：登记并 emit Started/Retried 后，spawn 后台 drive，立即返回 AcceptedAttempt。
4. 在 orchestrator 中统一 emit 每次 transition，补 success/failure terminal emission；每个 await 前后检查 Cancelled/terminal。
5. 修改 `debug_cancel` 使 Cancelled snapshot 优先可见；补竞态测试。
6. 为 Java 入口增加 request/attempt metadata 与三态 snapshot adapter，不把 Java provider 塞进 native provider registry。
7. 前端 operation tests：accepted response、事件顺序、hydrate、cancel/retry projection、Java warming/unavailable。
8. 统一格式化、cargo test/clippy、pnpm check:quick。

## 非目标

- 不迁移 Java JDTLS build/plan 逻辑到 Rust。
- 不改断点/source reveal/session registry ownership。
- 不实现进程级 build cancellation（只先保证 attempt 状态不复活）。
