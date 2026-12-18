# Design（子任务 1）：外部根注册表与三栈探针

## 模块与字段

- `src-tauri/src/lsp/plugin/types.rs`：新增 `ExternalRootKind`（SdkStdlib/DependencyCache/Archive，serde camelCase）、`ExternalRootProbeOp`（Exec{tool,args} / Script{body} / JavaHome 三臂）、`ExternalRootProbe`（op、kind、label、path_suffix、missing_hint 可选、逐行解析函数指针默认 parse_lines）、`LspPlugin` 两字段 `external_root_probes` 与 `external_dependency_entry_probes`（builtin 默认空）及两个 with_* builder。函数指针先例：initialization_options_provider。
- 三栈声明在各自 builtins/go.rs、rust_lang.rs、java.rs（cargo metadata 解析函数放 rust_lang.rs 并带单测；其余用默认逐行解析）。
- 新文件 `src-tauri/src/lsp/external_roots.rs`：注册表结构、探针 runner、纯函数（候选转根、条目转根）、DTO ExternalRootDto 与快照 DTO（roots 与 entries 两列表）。Rust 侧 mod.rs 只加 mod 声明与 pub use（红线 9）。
- LspManager 新增字段持有注册表（与 preauth 表同生命周期、同分桶键）及方法 `external_root_snapshot`（async）：缓存命中直接返回；未命中或 force 时执行探针、过滤存在性、写缓存。
- 命令 `lsp_external_roots`（lsp/commands.rs，薄层）注册进 lib.rs 的 invoke handler；前端 lspApiTypes 加 DTO 类型、lspApi 加 getExternalRoots 薄封装。

## Runner 语义

- op 执行：Exec 走 core::exec::collect，Script 走 collect_script，JavaHome 走 process::resolve_java_home；目标 ExecTarget 与 cwd（条目探针为项目根）由调用方传入（命令层经 manager.project_exec_target 与 project_path 取得，此处不另建环境解析）。
- 每条探针输出经其 parse 函数得候选路径列表，逐项拼 path_suffix 后以 test -d 经 collect 判定存在（JavaHome 臂输出为空即无候选）。
- 根条目：存在则注册 available=true；不存在且探针有 missing_hint 则注册 available=false 带 hint；不存在无 hint 则丢弃。
- 条目表（entries）：只收存在者；kind 固定 DependencyCache；label 取路径末段（通用推导，模块名/包目录名）。条目探针失败整条跳过。
- 单条探针命令失败（exit 非零或工具缺失）：debug 日志后跳过该条，不影响整批。

## 缓存

键为 (project_path, language_id) 字符串对；值为快照（含两表）。force 时覆盖。无 TTL、无落盘、无容量上限（单项目条目量级为数百级，由 go list/cargo metadata 决定；跨语言键天然分桶）。

## 测试分层（TDD 先红）

- 纯函数：默认逐行解析（含空行与空白裁剪）、候选转根三态、条目末段 label、注册表分桶隔离与 force 刷新。
- 解析器：rust_lang.rs 的 cargo metadata 解析（正常多包、manifest_path 缺失、畸形 JSON 回空）。
- 声明护栏：三栈 builtins 各加测试断言探针字段（工具/参数/kind/后缀/hint），风格同既有 go_plugin_probes_the_toolchain_not_gopls。
- 无真机环境（go/rustc/java 不存在）的 CI 上探针执行本身不设断言，只断言纯函数与声明（执行路径以 Local 手测补）。

## 回滚

字段与命令全新增、无消费者时惰性不触发；回滚即删三栈声明与命令注册。
