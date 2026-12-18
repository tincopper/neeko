# 外部根注册表与三栈探针

## Goal

建成统一的 ExternalRoot 注册表：插件声明探针、后端在项目目标环境执行探针、结果按 (project_path, language_id) 内存缓存并经命令返回根快照 DTO。Go / Rust / Java 三栈各写探针声明，通用模块零语言名分支。

跨子任务契约见父任务 design.md 第 1、2、3、6 节；本文件只记本子任务验收面。

## Requirements

- R1-1 模型：ExternalRootDto 含 kind（SdkStdlib/DependencyCache/Archive）、label、path、language_id、available、hint（可选）。缺失无 hint 的候选不注册；有 hint 的缺失以 available=false 注册。
- R1-2 插件数据：LspPlugin 新增根探针与依赖条目探针两字段（builder 惯例），操作形态支持 Exec / Script / JavaHome 三臂；行解析器为函数指针、默认逐行取非空。探针字段不进前端 extension-map DTO。
- R1-3 三栈声明：
  - Go：GOROOT（go env GOROOT 加 /src）、Module Cache（go env GOMODCACHE）；依赖条目 go list -m -f {{.Dir}} all（cwd 项目根）逐行。
  - Rust：rust stdlib（rustc --print sysroot 加 /lib/rustlib/src/rust/library，missing_hint 指向 rustup component add rust-src）、Cargo Registry（Script 打印 CARGO_HOME 或 HOME/.cargo 下 registry/src）；依赖条目 cargo metadata 解析（解析器在 rust_lang.rs，取各 package 的 manifest_path 父目录去重）。
  - Java：JDK Sources（JavaHome 臂加 /lib/src.zip，Archive）、Maven Repository（Script 打印 MAVEN_REPO 或 HOME/.m2/repository）。无依赖条目探针。
- R1-4 执行：探针走 core::exec 的 collect / collect_script（红线 1），目标为项目环境（经 LspManager::project_exec_target 解析）；依赖条目探针 cwd 为项目根（该根在目标环境内的路径串）。单条探针失败静默跳过记日志，不影响其余条目与整批结果。
- R1-5 存在性：候选路径以 test -d 经同一 collect 判定（全环境同路）；JavaHome 臂复用 process::resolve_java_home（既有环境分片缓存，不另起缓存）。
- R1-6 缓存：按 (project_path, language_id) 内存缓存快照；命令参数 force 为 true 时重探并刷新。无 TTL、不落盘。
- R1-7 命令：lsp_external_roots(project_path, language_id, force) 薄命令（红线 6：校验加调度到 LspManager），注册进 invoke handler；前端在 lspApi 加类型与 getExternalRoots 薄封装。

## Acceptance Criteria

- [x] Go/Rust/Java 三插件的探针声明有护栏测试（沿用各 builtins 模块既有声明测试惯例）：工具名、参数、kind、后缀、hint 逐项可断言。
- [x] 纯函数路径全覆盖单测：逐行解析、cargo metadata 解析（父目录去重、畸形 JSON 不炸）、候选转根（存在/不存在有无 hint 三态）、缓存分桶隔离（跨 project、跨 language 不串扰，force 刷新）。
- [x] Local 手测：Go 项目快照含 GOROOT 与 Module Cache 两根且路径真实存在；Rust 项目 sysroot library 目录存在时根 available、缺失时根 available=false 且 hint 非空；Java 项目 JDK Sources 命中条件成立时出现（无 JDK 时不出现且不报错）。
- [x] 远程环境（WSL 优先）：探针在目标环境执行，返回远程路径不被翻译到本机；无真机则在子任务总结显式标注未验。
- [x] 未声明探针的其余语言行为不变（既有 registry/instance 测试全绿）。
- [x] check:quick 在子任务收尾跑一次并通过。

## Out of Scope

- 导航消费、Quick Open 消费（子任务 2、3）。
- 手动添加根、落盘持久化（Q2-A 推迟）。
- 探针字段进前端 DTO。

## 完成总结（2026-12-17）

- 改动：`lsp/plugin/types.rs`（ExternalRootKind/ExternalRootProbe/ExternalRootProbeOp/parse_lines + 两字段与 builder）、`lsp/plugin/builtins/{go,rust_lang,java}.rs`（三栈声明与护栏测试）、`lsp/external_roots.rs`（注册表、runner、DTO、纯函数与测试）、`lsp/manager.rs`（external_root_snapshot）、`lsp/commands.rs` + `lib.rs`（lsp_external_roots 注册）、`lsp/mod.rs` + `plugin/mod.rs`（导出）、前端 `lspApi.ts`/`lspApiTypes.ts` + `externalRootsApi.test.ts`。
- 测试证据：cargo test --lib external_roots（7 passed）、plugin::builtins（25 passed）、cargo clippy --all-targets -D warnings 通过、vitest externalRootsApi.test.ts（4 passed）、pnpm check:quick 30/30 通过。
- Local 手测（临时 ignored 测试端到端跑 runner 后已删）：Go GOROOT=/opt/homebrew/Cellar/go/1.26.4/libexec/src、Module Cache=/Users/tomgs/go/pkg/mod；Rust stdlib=/Users/tomgs/.rustup/toolchains/1.99.0-aarch64-apple-darwin/lib/rustlib/src/rust/library、Cargo Registry=/Users/tomgs/.cargo/registry/src；Java JDK Sources=.../openjdk@21/.../Home/lib/src.zip、Maven Repository=/Users/tomgs/.m2/repository，六根全部 available=true。
- 远程（WSL/SSH）手测未做（无真机），探针走 core::exec + require_project_exec_target 与既有命令同源，待真机验证。
- 依赖条目探针（go list / cargo metadata）未在真实 Go/Rust 项目手测（当前仓库非 Go 项目；cargo metadata 解析器有单测覆盖）。
