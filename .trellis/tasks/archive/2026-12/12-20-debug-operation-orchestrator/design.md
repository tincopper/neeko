# Debug Operation Orchestrator 设计

## 目标形态

```text
debug_start(DebugRequest)
  -> AttemptRegistry.insert
  -> orchestrator.drive(attempt_id, request)
       -> Preparing: resolve_exec_workspace + build provider plan
       -> Building: dap::build::build_test_binary
       -> ArtifactReady: provider.resolve_artifact
       -> Starting: launch::start_session_config(derived LaunchConfig)
       -> Running(sessionId) / Failed(error)
  -> dap-attempt events
```

`DebugRequest` 只描述用户意图；resolved `program` 只能由当前 attempt 的 `ArtifactReady` 转换产生。

## 模块边界

```text
src-tauri/src/dap/attempts/
  types.rs          DebugRequest / DebugTarget / DebugArtifact / DebugAttempt（已有）
  state_machine.rs  transition（已有，补新状态链测试）
  registry.rs       attempt 所有权（已有）
  api.rs            attempt event（已有）
  providers/
    mod.rs          纯声明 / pub use
    provider.rs     DebugBuildProvider trait + BuildSpec + ArtifactResolution
    go.rs           Go 包目录 + 构建命令 + -o 产物
    rust.rs         Cargo manifest / target flag + JSON artifact parser
  orchestrator.rs   drive pipeline，依赖 DapManager / build / launch；不含 Tauri
```

依赖方向：`commands -> DapManager -> orchestrator -> {build provider, dap::build, launch}`。Tauri 只出现在 commands 与 events sink。

## 核心类型

```rust
pub struct BuildSpec { command: String, cwd: String, artifact_hint: Option<String> }

#[async_trait]
pub trait DebugBuildProvider: Send + Sync {
    fn language(&self) -> DebugLanguage;
    async fn plan_build(&self, exec: &ExecWorkspace, request: &DebugRequest) -> Result<BuildSpec, AppError>;
    async fn resolve_artifact(&self, exec: &ExecWorkspace, build: &DebugBuildOutput) -> Result<ArtifactResolution, AppError>;
}

enum ArtifactResolution {
    Ready(DebugArtifact),
    Ambiguous { candidates: Vec<String> },
    Missing,
}
```

`DebugArtifact.adapter` 用 canonical string（`go`/`lldb`/`java`），与 `AdapterKind::as_str()` 同源。

## 关键决策

- 构建命令字符串仍由 provider 生成，但只在 Rust 内部使用，不暴露为前端提供的 IPC 字段。
- `build_test_binary` 已经做命令校验、平台 shell、cwd containment 与 2MB 截断，直接复用。
- Cargo artifact 解析是纯函数：逐行清洗 ANSI/`\r`，只取 `reason=compiler-artifact` + `profile.test` + `executable`；sourceHint 后缀匹配消歧。
- Go 产物路径复用 `goDebugBinaryRelPath` 语义：不安全字符替换为 `_` 并追加 FNV-1a 8 hex，避免子测试名冲突。
- Java：本阶段不接 build provider，`debug_start` 对 Java target 返回 `Warming`/`Unavailable` 风格的 terminal attempt 错误，或保持现有前端 launch 路径；不复制 Java 语言逻辑到 Rust。

## 测试

- `build/go.rs`：包目录推导、build command 字符串、`-o` 产物绝对路径。
- `build/rust.rs`：cargo JSON 多 artifact + sourceHint 消歧、无候选 `Missing`、多候选 `Ambiguous`。
- `orchestrator.rs`：假 build executor + FakeAdapter 端到端：首个 attempt 使用 bin-1，retry 使用 bin-2；失败不建 session；terminal sticky。
- manager/command：attempt 状态随事件递增，终态不可复活。

## 非目标

- 不迁移 AST/LSP discovery、编辑器 tab/source reveal、断点持久化。
- 不删除现有前端 native debug 启动链；切换入口单独做。
- 不新增 `program` 入参；不把 Java 语言逻辑搬进通用 Rust domain。
