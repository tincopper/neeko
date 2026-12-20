# 修复 Debug Rerun 使用旧代码

## Goal

修复 Rust/Go native Debug 的 Rerun 在源码修改后仍启动旧二进制的问题；Rerun 必须重新构建、解析最新产物并启动调试会话。

## Requirements

### P0：已完成的行为修复

- Rust / Go native Debug 的 Rerun 必须重新执行原始的无头构建流程。
- Rerun 必须从最新源码重新解析调试产物路径，再启动 DAP 会话。
- DAP 在握手阶段收到 `stopped` 后不得被后续 Running fallback 覆盖。
- 现有首次 Debug、Java JDTLS Debug、停止旧会话和启动互斥行为保持不变。

### P1：Debug Attempt Domain 基础

- 后端新增 attempt contracts：request、artifact、attempt、error、cause、state。
- 后端新增纯状态机，非法转换必须失败，终态必须粘滞。
- 后端新增按 project 隔离的 AttemptRegistry：保留全部可观察历史，retry 创建新 attempt，不删除旧记录。
- P1 不改变现有 Tauri 命令、前端入口、build provider、断点 fan-out 或 DAP session ownership。

### P2：数据化 Rerun Recipe（已完成）

- 前端 `DebugLaunchIntent` 从 `replay` 闭包改为 `DebugRunRecipe` 数据：`native`（request 语义，重放时重新 plan/build）、`java`（JDTLS target）、`config`（配置快照）。
- `replayDebugRecipe` 为注册式 dispatcher：native 由 `exec/launch.ts` 注册，Java 由 `javaDebugStore` 注册，config 由 `sessionSlice` 注册；dispatcher 本身零业务静态依赖（无循环依赖）。
- `setRerun` 闭包注册 API 已删除；所有 rerun 走 recipe 重放，native 不再复用旧 program。

### P3：后端 Operation Facade（已完成）

- Rust 新增 `dap::attempts::{api, registry, state_machine, types}`：typed DTO、attempt 状态机、per-project registry。
- `DapManager` 暴露 `start_attempt / retry_attempt / cancel_attempt / list_attempts`。
- 新增 thin commands：`debug_start` / `debug_retry` / `debug_cancel` / `debug_list_attempts`。
- 新增 `dap-attempt` 事件（Rust 常量 + 前端 mirror + eventsSlice projection `attemptsById`）。
- `DebugStartRequest` 不含 resolved `program`；attempt/artifact 事实由后端拥有。
- 注意：本阶段 operation 只登记/转换 attempt 快照，尚未驱动 build provider 与 DAP session；build provider 迁移（Rust/Go/Java 构建规划下沉）仍是后续独立任务。

## Acceptance Criteria

- [x] native Debug 首次启动后调用 Rerun 会再次执行构建 hook。
- [x] Rerun 使用重新构建得到的产物路径创建新的 DAP launch config。
- [x] Java Debug 的现有 Rerun 行为不受影响。
- [x] stopped during handshake 的回归测试通过。
- [x] P1 attempt contracts、state machine、registry 完成并有 Rust 单元测试。
- [x] P1 不改变现有 Debug 运行行为。
- [x] 相关 Rust 测试、`pnpm check:quick` 通过。

## Notes

- Keep `prd.md` focused on requirements, constraints, and acceptance criteria.
- Lightweight tasks can remain PRD-only.
- For complex tasks, add `design.md` for technical design and `implement.md` for execution planning before `task.py start`.
