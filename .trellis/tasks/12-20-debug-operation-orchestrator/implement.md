# 实施计划：Debug Operation Orchestrator

## 变更边界

本批只做后端 operation 驱动 native Debug 流水线：

- 新增 `src-tauri/src/dap/attempts/providers/`：provider trait + Go/Rust 实现。
- 新增 `src-tauri/src/dap/attempts/orchestrator.rs`：驱动 attempt 状态转换、构建、DAP launch。
- 修改 `DapManager::start_attempt/retry_attempt/cancel_attempt` 接入 orchestrator；保持 commands 薄。
- 修改 `dap-attempt` 事件广播以覆盖所有中间状态，而不只是 started/retried/cancelled。
- Java 保持现有 JDTLS 启动链；本阶段只登记 attempt，不迁移 Java 语言逻辑。

明确不做：

- 不删除/切换前端 native debug 现有启动链；
- 不迁移 LSP/graph discovery、断点持久化、source reveal；
- 不新增 resolved `program` 入参；
- 不把语言差异写成通用文件的 `language == "go"` 分支。

## 实施顺序

1. 定义 `BuildSpec` / `ArtifactResolution` / `DebugBuildProvider` 与 build provider registry（按 `DebugLanguage` 枚举分发）。
2. 实现 Go provider：包目录推导、build command、显式 -o 产物路径；纯函数可测。
3. 实现 Rust provider：manifest / target flag 解析（纯函数），cargo compiler-artifact 行解析与 sourceHint 消歧。
4. 实现 orchestrator：持有 `Arc<DapManager>`（或 DapContext 风格依赖）+ build provider registry + event sink；按 attempt 状态机推进，所有状态写入经过 `AttemptRegistry::transition`。
5. 修改 manager/commands：`start_attempt` 同步登记后 `tokio::spawn` 驱动；`retry_attempt` 创建新 seq 并驱动；cancel 只做状态机转换（构建取消是 best-effort， phase 结束后检查 Cancelled 不再继续）。
6. 事件：用 attempt snapshot 广播每个状态变化；事件名保持 `dap-attempt`。
7. 测试：provider fixture 测试、orchestrator FakeAdapter 端到端、manager/command 状态推进测试；跑 Rust filter + clippy + `pnpm check:quick`。

## 验收

- native request 走后端构建，artifact 只来自当前 attempt。
- retry 使用新 artifact，旧 attempt 保留且 terminal sticky。
- 失败/歧义输出结构化错误，不建 DAP session。
- 不出现语言字符串分支（由 `DebugLanguage` 枚举 match 强制穷举）。

## 回滚

删除 `attempts/providers` + `orchestrator.rs`，manager facade 回到仅登记/取消 attempt；保留 P1/P3 contracts 与既有前端 recipe rerun。
