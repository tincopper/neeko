# 前端 Debug Operation 入口切换

## Goal

将前端 Debug 入口切换到 backend `debug_start` / `debug_retry` operation API，消费 `dap-attempt` 投影，统一 native/config/Java 的 request 身份和 attempt 状态，并在新路径稳定后清理旧闭包 rerun 兼容路径。

## Requirements

- 所有 Debug 入口构造统一的 `DebugRequest`，不含 resolved `program`、build command 或闭包。
- native Rust/Go、config launch、Java JDTLS 都以 `requestId` / `submissionKey` / workspace identity 关联 attempt。
- 前端订阅 `dap-attempt` 事件并更新 attempt projection；attempt projection 不能推断 DAP session liveness，session status 继续来自 DAP session 事件。
- `debug_start` 返回 accepted attempt；前端以事件和显式 list snapshot 获得后续状态。
- Rerun 通过 `debug_retry(requestId)` 创建新 attempt；不通过 `lastLaunch.replay` 闭包重放。
- 保留旧 DAP start API 作为迁移 fallback，直到 native/config/Java 三条入口都有 operation contract 测试。
- workspace identity 必须贯穿 request；workspace 切换时 fail closed。

## Acceptance Criteria

- [x] gutter/native Debug 入口构造 request 并调用 `debug_start`。
- [x] DebugPanel Rerun 调用 `debug_retry`，不再调用 closure replay。
- [x] config launch request 可通过 operation API 登记并收到 attempt event。
- [x] Java launch 至少绑定 request/attempt identity，现有 JDTLS 行为不变。
- [x] attempt event 更新 store projection，reload/hydrate 可通过 `debug_list_attempts` 恢复。
- [x] 旧 rerun closure API 和兼容字段在所有调用迁移后删除。
- [x] 相关前端测试、Rust tests、`pnpm check:quick` 通过。
