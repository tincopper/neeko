# 后端 Debug Operation 驱动构建与启动

## Goal

把 Rust/Go 的构建计划和产物解析下沉到 Rust Debug Domain，让 `debug_start` / `debug_retry` 真正驱动 build → artifact → DAP session，并推动 attempt 状态；Java 保持既有 JDTLS 链路，但获得 attempt 可观测性。

## Requirements

- Rust 新增 native build provider（Go / Rust），由 `DebugRequest.target` 的 tagged union 分发，通用层禁止按语言字符串分支。
- Go provider：从 `source_file` + 执行单元根推导包目录与 `go test -c -o / go build -o` 命令；产物路径由 `-o` 显式确定。
- Rust provider：从 `source_file` 向上定位 `Cargo.toml` / target flag；解析 `cargo --message-format=json` 的 `compiler-artifact` 行，按 `sourceHint` 消歧为唯一可执行产物。
- 构建执行走 `dap::build::build_test_binary`，继续复用统一 exec、shell 选择和 2MB 双流上限；不新造进程执行路径。
- `debug_start` / `debug_retry` 在登记 attempt 后驱动流水线：Preparing → Building → ArtifactReady → Starting → Running；失败走 BuildFailed / StartFailed 终态，artifact 只来自当前 attempt。
- attempt 状态变化通过 `dap-attempt` 事件广播；artifact 事实（program / fingerprint / adapter）由后端产生，前端不得传入 resolved `program`。
- Java/JDTLS 保持现有 `debug_java_start` 链路；阶段内只把 attempt 生命周期映射到现有三态输出，不迁移 Java 语言逻辑。
- 前端保留 AST/LSP discovery、断点与 source reveal；不把语言发现逻辑搬进 Rust。

## Acceptance Criteria

- [x] Go native `debug_start`：后端生成 build 命令并成功构建，attempt 中出现 artifact，`program` 指向本次构建的二进制。
- [x] Rust native `debug_start`：后端解析 cargo JSON artifact，按 sourceHint 消歧；多候选歧义返回结构化为 `binary_ambiguous`，无候选为 `binary_not_found`。
- [x] `debug_retry`：创建新 attempt（seq+1），重新规划/构建，绝不读取上一 attempt 的 artifact；旧非终态 attempt 收敛为 `Cancelled`。
- [x] 构建/启动失败会以终态 attempt + error 落库并通过 `dap-attempt` 广播；终态不可被迟到事件复活。
- [x] attempt 状态机新增/使用的转换都有 Rust 单测；build provider 有 fixture 测试（cargo JSON 多候选、go `-o` 路径）。
- [x] `cargo test` 相关 filter、clippy 与 `pnpm check:quick` 通过。

## Notes

- 本阶段不删除前端现有 native debug 链路，先让后端 operation path 可独立验证；切换前端入口是后续独立任务。
- build provider 与 artifact parser 是纯逻辑优先，构建执行才走 IO；让大部分行为能用 fixture 测试。
- `DebugRequest` 继续不含 resolved `program`；这是本重构的核心不变量。

## Review fixes applied

- AttemptRegistry now owns immutable request snapshots; retry accepts only `request_id`, so callers cannot mutate the request under an existing identity.
- Attempt failures use one `AttemptTransition::Failed(AttemptError)` edge from every non-terminal state; no error-code/state mapping can leave an attempt stuck in Preparing or ArtifactReady.
- Providers receive the full request during artifact resolution; Rust selects test vs main profile and uses source-file hint for Cargo candidate disambiguation.
- Orchestration executes through the already-resolved `ExecWorkspace` via `build_test_binary_in_workspace`, avoiding a second workspace resolution during one attempt.
- Java no longer falls back to Go provider; unsupported Java native operation fails explicitly.
- Operation commands currently await the orchestrator and return the final attempt snapshot; converting them to immediate accepted-attempt + detached background execution requires an Arc-owned AppState operation service and is intentionally a separate lifecycle change.
