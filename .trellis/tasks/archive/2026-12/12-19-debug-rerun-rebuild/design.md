# Debug Domain 重构设计

## 目标

将 Debug 运行从“前端闭包 + 快照 LaunchConfig”演进为“请求 → attempt → artifact → DAP session”的显式领域模型，消除 native Rerun 复用旧二进制的表示缺陷。

## 最终架构

- 前端保留语言发现、LSP enrichment、目标构造、编辑器停点展示。
- Rust Debug Domain 负责运行 attempt、构建/产物事实、操作生命周期与 DAP session 绑定。
- 现有 `dap/` 继续负责 DAP 协议、session、breakpoint intent、source translation；新 domain 通过 `DapManager` 驱动它，不复制这些职责。
- 前端 Debug store 只保存 backend snapshot、用户选择和展示历史，不维护 backend 资源 liveness 的影子副本。

## P1 范围

P1 只新增后端 attempt contracts、纯状态机和 registry：

- `src-tauri/src/dap/attempts/types.rs`
- `src-tauri/src/dap/attempts/state_machine.rs`
- `src-tauri/src/dap/attempts/registry.rs`
- `src-tauri/src/dap/attempts/mod.rs`

P1 不改变命令注册、现有启动链、前端入口、断点 fan-out 或构建执行。

## 核心类型

```rust
DebugRequest      // 用户意图；P1 只定义形状，不接 IPC
DebugArtifact     // 一次 attempt 产生的产物事实；P1 只作为可选字段
DebugAttempt      // request + attempt identity + lifecycle snapshot
AttemptState      // Requested / Preparing / Building / ArtifactReady / Starting / Running / Stopped / Terminated / Failed / Cancelled
AttemptCause      // Initial / Retry / Reattach
AttemptError      // stable code + message + bounded output tails
AttemptTransition // pure state machine input
```

`DebugAttempt` 不拥有 `DapSession`，只保存 `session_id`。Session 资源所有权继续属于 `SessionRegistry`。

## 状态机契约

状态转换由纯函数 `transition` 唯一决定：

- terminal (`Terminated`, `Failed`, `Cancelled`) 是吸收态；
- terminal 状态拒绝任何 live 状态写入；
- `ArtifactReady` 只能从 `Building` 进入；
- `Starting` 只能从 `ArtifactReady` 进入；
- `Running` 只能带 session id；
- `Stopped` 只能从 `Running` 或 `Starting` 进入；
- 非法转换返回结构化 `AttemptTransitionError`，不静默修正。

`transition` 不执行 IO、不访问锁、不依赖 Tauri，直接表格化测试。

## Registry 契约

`AttemptRegistry`：

- per-project 存储全部 attempts，历史可读；
- 为每个 request 维护单调 `seq`；
- `insert` 只接受新 attempt；
- `update` 只能应用合法 transition；
- `retry(request_id, cause)` 生成新 attempt，旧 attempt 仅标记 `Cancelled`（不删除历史）；
- `list_project` 返回全部 attempts，资源稀缺只影响调度，不影响可观察集合；
- registry 不解析语言、不执行构建、不操作 DAP session。

P1 使用同步短临界区 `Mutex`，禁止跨 await 持锁。后续 orchestrator 才负责把 attempt 驱动到真实 IO。

## 后续阶段

- P2：Rust/Go/Java build providers 与 artifact resolution。
- P3：`debug_start` / `debug_retry` / `debug_cancel` / attempt events。
- P4：前端 request/attempt projection 切换。
- P5：删除 closure rerun 与旧 build IPC。
