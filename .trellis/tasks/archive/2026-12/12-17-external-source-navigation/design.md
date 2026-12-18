# Design：统一外部库源码导航机制（父任务）

> 跨子任务契约以本文件为准；实现细节以各子任务 design.md 为准。

## 1. ExternalRoot 模型（子任务 1 产出）

后端模型 ExternalRoot，前端 DTO 镜像（serde camelCase 序列化）：

- `kind`：SdkStdlib / DependencyCache / Archive。UserAddedRoot 推迟（Q2-A），枚举不预留该 variant；后续加类只加 variant，消费侧 match 强制处理（开闭原则）。
- `label`：展示名（GOROOT、Module Cache、rust stdlib、JDK Sources），来自插件探针声明。
- `path`：目标环境内绝对路径（Local/WSL/SSH 各自语义，不互译）。
- `language_id`：归属插件语言。
- `available` 与 `hint`：探针命中但路径不存在、且探针声明了 missing_hint 时的不可用条目（如 Rust 缺 rust-src）；无 hint 的缺失不注册。

注册表内存缓存，按 (project_path, language_id) 分桶，与 preauth 同构（src-tauri/src/lsp/preauth.rs）；环境由既有「项目到 ExecTarget」唯一解析决定。不落盘（Q2-A）。懒探测：首次需要时执行并缓存，force 参数才重探；无 TTL（Q4）。

## 2. 插件探针数据（红线 15 落点）

LspPlugin（src-tauri/src/lsp/plugin/types.rs）新增字段，均走既有 with_* builder 惯例：

- `external_root_probes`：根探针列表。每条探针含：操作（Exec 工具加参数 / Script 脚本体 / JavaHome 特殊臂，操作形态复用 InstallOp 既有 Exec/Script 二分，JavaHome 臂复用 process::resolve_java_home 的环境分片缓存）、kind、label、path_suffix（探针输出路径要拼的后缀，如 GOROOT 输出拼 /src）、可选 missing_hint、可选行解析器（函数指针，默认逐行取非空行；先例是 initialization_options_provider 的 fn 指针字段）。
- `external_dependency_entry_probes`：依赖条目探针列表（子任务 3 用）。每条输出在项目根执行后命中的依赖目录绝对路径（逐行或经插件提供的解析器，如 cargo metadata 的 JSON 解析函数放在 rust_lang.rs 插件模块内——语言知识留在插件文件，通用 runner 只调函数指针）。Go 用现成逐行形态的 go list 命令即可。

探针字段只在后端内部使用，不进对前端的 extension-map DTO（该 DTO 有逐字段锁定测试，且前端不需要探针命令本身；前端只消费解析后的根快照 DTO）。通用模块禁止出现语言名与语言白名单（红线 15 判据不变）。

## 3. 三栈探针声明（子任务 1，写在各自 builtins 模块）

- Go（go.rs）：Exec `go env GOROOT`，后缀 /src，SdkStdlib，label GOROOT；Exec `go env GOMODCACHE`，无后缀，DependencyCache，label Module Cache。依赖条目：Exec `go list -m -f {{.Dir}} all`（cwd 为项目根），逐行。
- Rust（rust_lang.rs）：Exec `rustc --print sysroot`，后缀 /lib/rustlib/src/rust/library，SdkStdlib，label rust stdlib，missing_hint 为 rustup component add rust-src 的可操作文案；Script 打印 cargo home 下 registry/src（环境变量 CARGO_HOME 优先、缺省 HOME/.cargo），DependencyCache，label Cargo Registry。依赖条目：Exec `cargo metadata --format-version 1`（cwd 项目根），解析器在 rust_lang.rs：取 packages 各 manifest_path 的父目录、去重。
- Java（java.rs）：JavaHome 臂，后缀 /lib/src.zip，Archive，label JDK Sources；Script 打印 Maven 本地仓库（MAVEN_REPO 环境变量优先、缺省 HOME/.m2/repository），DependencyCache，label Maven Repository。无依赖条目探针（Maven 仓库整体不进 Quick Open，见子任务 3 设计）。

探针执行统一走 core::exec 的 collect / collect_script（红线 1），目标为项目环境；存在性判定用 test -d 经同一 collect（不为 Local 单开 std::fs 分支）。探针失败（工具不在 PATH 等）该条静默跳过并记 debug 日志，不拖垮整批。

## 4. 导航链契约（子任务 2）

- 环境分发：preload_navigation_target 与 ensure_document_open 的目标一律经 LspManager::project_exec_target(project_path) 解析，删除 Local 硬编码两处。
- 只读标记单一推导：能打开的 tab 若目标 FileRef 不在项目根下（相对根解析为 None）或为 jdt/虚拟身份，则 readOnly 为 true——与内容来自预读还是兜底加载无关，一处推导、两条加载路共用。判定只用 fileRef.ts 既有边界函数（relativeToRootOrNull、pathsContainFile），不自造字符串归一（红线 12）。
- references 预授权：新增专用命令 lsp_find_references（后端），与 definition/implementation 同构：发请求后记账 preauth 再返回。通用 lsp_request 通道仍不记账（lsp-domain.md 契约 2 不变），references 前端改走新命令；Find Usages 列表确认对项目外目标走既有只读打开路（loadDefinitionTargetContent 的外部读通道），不再走 openProjectFile。
- 来源标识：Tab 数据新增可选 origin（kind、label、rootPath），打开外部文件时按注册表最长前缀命中（在 FileRef 身份上判定包含关系）写入，仅展示：tab 标题旁徽标加 tooltip 全路径。注册表快照经子任务 1 命令获取，前端在 lsp feature 下建一个小型 zustand store 缓存（按 projectPath 与 languageId 分桶，与后端分桶同构）；拿不到快照时 origin 缺省，不阻塞打开。
- rust-src 提示：loadDefinitionTargetContent 失败且注册表中有同语言 available 为 false 的条目时，失败通知追加其 hint 文案。

## 5. Quick Open 契约（子任务 3）

- 后端新增门控列目录命令：入参 (project_path, language_id, root_path)；root_path 必须命中该项目该语言的已注册根（available 为 true），否则拒绝（红线 8 在本通道的落点）。命中后按目标环境列文件：复用 file 域既有目录树 walker 核心并以 Trusted 绝对根调用；若该核心无法以 Trusted 根复用，则在本域按 search 域 engine_local 的 ignore::WalkBuilder 同款实现（Local）加远程实现（经 executor 的 find 命令），二选一在子任务 3 设计里定死。返回绝对文件路径列表加 truncated 标记，上限进子任务 3 设计。文件扩展名按插件 extensions 过滤（语言知识仍只来自插件数据）。
- 索引范围：SdkStdlib 根全量列、DependencyCache 只列依赖条目探针命中的子目录（Go 模块目录、Cargo 包目录），DependencyCache 根整体与 Archive 根不进 Quick Open。Java 首期因此只有导航（无 Quick Open 条目）；JDK 源码经 jdt 通道打开不受影响。
- 前端：fileIndexLoader 在首次打开 Quick Open 时懒加载外部条目（每项目只加载一次，失败静默降级为只有项目文件）；条目带根 label 展示，排序项目文件在前（GoLand 原则）。确认打开外部条目走 openExternalReadOnlyFile 并写入 origin（沿用子任务 2 的 Tab origin 字段）。

### 5.1 External Libraries 文件树契约（子任务 4，Q5）

- 位置与形态：文件树根节点下、工作区条目之后追加合成节点 External Libraries（专用图标），展开后按根分组（label 加 kind 徽标），DependencyCache 条目嵌在根之下；无快照不渲染。
- 数据与加载：分组数据来自注册表快照（前端快照 store）；逐层展开经子任务 3 的门控列目录命令泛化形态（subpath 加 max_depth=1）按目录取子项，不注册 watcher、不进工作区索引与默认文本搜索。
- 交互：文件点击走只读打开并带 origin（子任务 2 字段）；变更类操作（新建/重命名/删除/拖入）对外部行抑制；不可用根禁用加 hint 显示。
- Archive 根：节点可见，展开列 zip 首层模块（子任务 4 的命令分支）；模块以下的文件级浏览不在首期验收内（经子任务 2 跳转打开），为已知与 IDEA 的差距，记入子任务 4 的 Out of Scope。

## 6. 安全模型小结（红线 4/5/8）

- 导航读：preauth 不变（只有 LSP 实际返回过的 uri 可读，FIFO 64、512KiB 上限、读取前 canonicalize）；
- Quick Open 列与读：注册表命中为门（新命令、服务端校验），路径消费前 canonicalize，caps 不变；
- 既有 read_external_file_content（Console 点击通道）不变：用户手势触发、绝对路径、只读、上限既有，本任务不收紧（父 prd 验收已修正表述）；
- 新增 IPC 载荷均在红线 4 的 2MiB 内：根快照为小列表；列目录结果有条目上限并带 truncated。

## 7. 兼容与回滚

- 三栈探针全为新增插件字段，未声明探针现有语言行为逐字节不变（N/A 根）；
- 导航链改动只收紧误标可编辑与补环境分发，不改 LSP 协议与 capability 声明（红线 14 不受影响）；
- 每子任务独立归档；回滚按子任务逆序（3、2、1），子任务 1 的命令与字段可保留无害（无消费者时惰性不触发）。

## 8. 未决 spike（实现期验证，不阻塞规划）

1. gopls / rust-analyzer 对 stdlib 与依赖恒返回 file:// 路径——子任务 2 手测时抓真实响应确认（调研 §5-1）；若出现自定义 scheme，归一层（UnifiedLocation 与前端 location 解析）补一臂。
2. 远程（WSL/SSH）下探针输出的路径形态与 test -d 可用性——子任务 1 的手测项，至少验 WSL 一例。
