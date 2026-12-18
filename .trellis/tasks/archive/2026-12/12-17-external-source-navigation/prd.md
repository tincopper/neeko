# 统一外部库源码导航机制

## Goal

让编辑器能查看、打开、搜索、跳转工作区之外的语言底层/依赖源码（Go 的 GOROOT 标准库与模块缓存、Rust 的 sysroot 标准库与 Cargo registry、Java 的 JDK 源码与 Maven 依赖等），参考 VSCode 与 GoLand/JetBrains 的实现，为多语言设计统一机制，而不是按语言各做一套。

调研落盘：`research/vscode-goland-external-sources.md`（VSCode / GoLand / 三语言 LSP 对照与可迁移原则）。

## Confirmed Facts（代码实测，非推测）

### 现状：碎片机制已存在，但无统一「外部根」概念

- LSP 单跳跳转已有项目外通道：后端在 definition/implementation 响应返回前把目标 uri 记入 preauth 表（按 project+language 分桶、FIFO 64、`src-tauri/src/lsp/preauth.rs`），前端可凭 uri 只读打开项目外目标（`src/features/lsp/api/definitionTarget.ts::loadDefinitionTargetContent` 分流项目内/项目外只读/`jdt://` 虚拟三态）。
- 项目外只读打开还有另一条通道：`read_external_file_content`（`src-tauri/src/common/file/external.rs`，绝对路径只读、512KiB 上限、Local/WSL/SSH 按 `ExecTarget` 分发），目前供 Console/Debug 路径链接使用（`openExternalReadOnlyFile`）。
- Java 结构最特殊：JDK/依赖符号走虚拟 `jdt://` uri，内容经 `java/classFileContents` 获取；`src.zip`/`-sources.jar` 物化落盘存在于 DAP 路径（`src-tauri/src/lsp/java_source_materializer.rs`）。Go/Rust 则恒为真实文件路径（gopls/rust-analyzer 的 file:// 回跳形态待集成实测，见调研 §5 未决项 1）。
- 插件数据（红线 15）目前只有根标记（Go `go.mod`、Rust `Cargo.toml`）与版本探测（Go 声明 `go version`），**没有任何插件声明外部源码根/探针**，全仓无 library root 注册表（grep `libraryRoot|externalRoot|searchRoots` 零命中）。

### 缺口（用户痛点的代码对应物）

1. **不可搜索**：全局文本搜索根恒为工作区根（`search_run`：根 = `WorkspaceRef::root()`，`src-tauri/src/search/commands.rs`）；Quick Open 文件索引只来自工作区 `readDirTree`（`src/features/quick-open/fileIndexLoader.ts`）；文件树只有工作区根。没有任何入口能按文件名/文本检索 GOROOT、模块缓存、Cargo registry。
2. **跳转链不完整**：
   - 预读命中时外部文件未被标记只读：`useLspNavigation.ts` 预读分支 `isExternalReadonly` 恒 false，项目外文件可能以可编辑 tab 打开（保存走项目内写路径，行为错误）。
   - `preload_navigation_target`（`src-tauri/src/lsp/commands.rs`）与 `ensure_document_open`（`src-tauri/src/lsp/document_open.rs`）硬编码 `ExecTarget::Local`：WSL/SSH 项目的外部目标预读/代开在本地盘找远程路径，必然落空（前端 preauth 兜底读能救单跳，但代开/链式语义不一致）。
   - references 响应不记账 preauth（`lsp-domain.md` 契约 2 明示通用 `lsp_request` 不记账）：Find Usages 命中项目外位置时，列表确认走 `openProjectFile` 项目内读盘（`symbolNavStore.ts::confirm` 非 implementations 分支），项目外目标打不开；references peek 预览同理依赖 `loadDefinitionTargetContent` 而无授权。
3. **无分类与标识**：外部 tab 只有文件名标题（`getFileName`），无「标准库/依赖/归档」来源标识；同名文件（stdlib 中大量 `os` 包文件等）无法区分。
4. **环境维度缺失**：现行通道按当前项目环境取数，但没有「同一逻辑根在 Local/WSL/SSH 下是不同物理根」的注册表；Rust 标准库源码还依赖 `rust-src` 组件是否安装，缺失时 rust-analyzer 跳转落空且无提示（调研 §3.2、§4.2）。

### 外部参照结论（详见 research 文件）

- VSCode：工作区是搜索/QuickOpen/文件树边界、不是打开边界；外部目录只能靠多根工作区文件夹冒充普通根，无标准库/依赖分类，搜索噪音与性能坑官方点名。
- GoLand/JetBrains：SDK（GOROOT）/ Library / Content Root 三分法；Scope（文件集合）实现「Search in libraries」；「Index entire GOPATH」默认不开是懒索引先例；库文件默认只读 + Reader mode；无源码 jar 用 Fernflower 反编译只读视图。
- 可迁移原则：采用 JetBrains 分类法（SdkStdlib / DependencyCache / Archive，UserAddedRoot 本期推迟见 Q2），根注册表按环境分片、探针在目标环境执行（红线 1）、打开不设限写入设门（红线 8）、搜索默认不含外部、显式 Scope 才含、依赖缓存只索引项目实际依赖子集。

## 任务结构（Q3 决策 A：父任务 + 三子任务）

| 子任务 | 交付物 | 依赖 |
| --- | --- | --- |
| `12-17-external-roots-registry` | `ExternalRoot` 模型 + 插件探针字段 + Go/Rust/Java 探测 + 注册表命令/DTO | 无（先行） |
| `12-17-external-navigation-chain` | 导航链修复（只读标记、环境分发、references 预授权、tab 来源标识、rust-src 提示） | 依赖注册表子任务的分类与 hint 数据 |
| `12-17-quick-open-external-files` | Quick Open 外部文件懒索引与只读打开 | 依赖注册表子任务的根与依赖条目探针 |
| `12-17-external-libraries-tree` | 文件树 External Libraries 合成只读节点（IDEA 式）与逐层懒加载 | 依赖注册表与列目录子任务（3）；origin 复用子任务 2 |

父任务不直接实现，以上表验收为准；跨子任务集成验收见 Acceptance Criteria。子任务 2、3 在子任务 1 完成后可并行；子任务 4 在子任务 3 的列目录命令泛化之后，顺序写进各自 `prd.md`/`implement.md`。

## Requirements（收敛后）

- R1 外部根模型：统一 `ExternalRoot`（类别 SdkStdlib/DependencyCache/Archive + 环境分片 + 插件探针数据声明），通用模块零语言名分支（红线 15）；探针走统一执行接口按项目环境执行（红线 1）。首期只做自动探测根（Q2 决策 A）：运行时派生、内存缓存、不落盘；手动添加根（UserAddedRoot）推迟到后续任务。
- R2 跳转与打开：definition/implementation 链式跳转（含从外部 tab 内继续跳转）、references 命中项目外位置可预览/打开；外部 tab 恒只读且带来源标识；预读与代开通道按项目环境分发（消除 Local 硬编码）。
- R3 搜索：Quick Open 可检索外部根文件（懒索引）。文件树 External Libraries 节点在首期（子任务 4，Q5）；全局文本搜索 Scope 不在首期（Q1 决策 A，见下）。
- R4 安全：外部读走自有命令 + 注册表/preauth 校验 + canonicalize（红线 8），capabilities 不 allow-all；恶意 LSP 返回任意绝对路径不得被凭回包直接放行。
- R5 语言覆盖：首批 Go / Rust / Java 三栈（探针各不同、模型同一）；其余语言按同一插件数据扩展，不预留抽象层（YAGNI）。

## Acceptance Criteria

- [ ] Go 项目中对标准库符号 Cmd+Click 跳转进入 `$GOROOT/src/...` 只读 tab，tab 内继续跳转到另一标准库符号成功（链式 ≥2 跳）。
- [ ] Rust 项目中跳转到 Cargo registry 依赖源码与 sysroot 标准库源码可打开；`rust-src` 未装时给出可操作提示而非静默无跳转。
- [x] Java 项目中 JDK 符号跳转仍经 `jdt://`/物化通道打开只读源码（不回退）。
- [x] Quick Open 能找到外部根中的文件（至少 GOROOT 文件）并打开为只读 tab。
- [x] 项目外 tab 不可编辑/不可保存；保存流程不被外部 tab 污染。
- [ ] WSL/SSH 项目的外部根解析在目标环境执行，路径不被翻译到本机盘符。
- [x] Quick Open 的外部读只能读取注册表命中根下的路径（后端门控回归测试）；导航读仍走 preauth（LSP 实际返回的 uri）。既有 Console 点击的 `read_external_file_content` 通道不变（用户手势触发、绝对路径、只读、512KiB 上限），不在本任务收紧。
- [x] 文件树根下有 External Libraries 节点，展开见各语言根分组，可逐层展开 GOROOT 到具体文件并只读打开；不可用根显示禁用态带 hint。
- [x] `pnpm check:quick` 通过（收尾单次）。

## 决策记录

- Q1（2026-12-17，用户选 A）：首期 = 外部根注册表+三栈探针 → 跳转链打通 → Quick Open 外部文件检索。全局文本搜索 Scope、文件树 Libraries 分区、符号搜索含库分期到后续任务。
- Q2（2026-12-17，用户选 A）：根只做自动探测、运行时派生不落盘（内存缓存，随项目/环境激活）；手动添加根推迟。

## Out of Scope（首期）

- 全局文本搜索含外部根 Scope、符号搜索（workspace/symbol）含库——Q1 决策 A 推迟，后续任务。文件树 External Libraries 已纳入首期（Q5）。
- 把外部根提升为可编辑（UserAddedRoot 编辑授权三级门）——首期只读。
- 反编译 Java 无源码 jar（Fernflower 等价物），首期沿用现有 jdtls 内容通道。

## 决策记录（续）

- Q3（2026-12-17，用户选 A）：父任务 + 三子任务（见「任务结构」），子任务 1 先行，2、3 依赖之。
- Q5（2026-12-17，用户原型反馈定版）：文件树新增 External Libraries 合成节点（子任务 4），推翻 Q1-A 中“文件树推迟”部分；全局文本搜索仍推迟。原型标注 6 已改。
- Q4（设计决策，记入 design.md）：懒探测——首次需要（导航分类/Quick Open 首次打开）时在目标环境执行探针并内存缓存，显式 `force` 参数才重探；工具链变更靠用户重探/重启会话刷新，不做 TTL。

## 原型（评审稿，随任务管理）

- 文件：`prototype/external-source-navigation.html`（单文件零依赖，直接浏览器打开）
- v2 按 Neeko 真实布局绘制（TitleBar/dock/FilesPanel/TabBar/EditorHeader/Dialog 既有组件），灰色区标“不改”、改动点编号 1-9；元素到真实文件再到子任务的完整映射见 `prototype/PROTOTYPE-MAP.md` 与原型底部映射表，各子任务 design.md 末尾「落点（原型映射）」节为函数级落点
- 覆盖：链式跳转与只读徽标（③④⑧，子任务 2）、Quick Open 外部条目（⑤，子任务 3）、注册表快照数据形态（⑨，子任务 1）、External Libraries 文件树（①②，子任务 4）、Find Usages 与失败提示（⑥⑦，子任务 2）
- 状态：v2 已由用户确认（2026-12-17，映射无问题），进入实施；原型细节与 design.md 冲突时以 design.md 为准

## 实施状态（2026-12-17）

- 四个子任务实现已完成：外部根注册表与三栈探针、导航链打通、Quick Open 外部文件检索、External Libraries 文件树节点；各自 prd 有完成总结。
- 自动化验证：后端 `cargo test --lib` 定向（external_roots 7 / external_root_list 9 / lsp::commands 13 / lsp::document_open 2 / plugin::builtins 25）与 clippy 全绿；前端新增/相关 vitest 全绿；`pnpm check:quick` 收尾通过。
- 未完成手测项（保持未勾选）：Go 标准库链式两跳真机 UI、Rust registry/sysroot 真机打开与缺 rust-src 提示 UI、Quick Open 真实项目命中、WSL/SSH 真机环境（探针与预读/代开环境分发已代码层消除 Local 硬编码）。
- 已知首期差距（Out of Scope 已记）：归档内文件级浏览/打开、全局文本搜索含外部根、外部文件可编辑提升、符号搜索含库。
