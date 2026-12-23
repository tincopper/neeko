# 优化代码编辑器的外部库导航与符号跳转

## Goal

让代码编辑器在 Java JDK、Go 外部库、Rust 外部库中保持一致的导航体验：外部源码可以继续进行代码跳转，用户可以按符号名称搜索并跳转，`Files: Locate Current File` 可以定位当前打开的外部文件。

## Background and confirmed facts

- 仓库已经有 External Libraries 基础能力：后端通过 `ExternalRoot` 探测 JDK、GOROOT、Go module cache、Rust sysroot/Cargo registry 和 Maven 根；前端以独立的合成树懒加载外部目录与归档条目。
- 外部普通文件通过 `openExternalReadOnlyFile` 以只读 tab 打开；外部归档叶子通过 `lsp_read_external_archive_entry` 物化到 Java 源码缓存后再打开。
- Java 的 LSP 定义跳转链已经支持 jdtls 的 `jdt://...?...` URI：后端记录 preauth，内容通过 `java/classFileContents` 获取，前端 tab 以 `jdt:/...java` 作为展示身份并保留原始 `virtualUri`。
- External Libraries 中的 JDK 归档叶子打开时只传递物化后的缓存路径和 `origin`，没有保留有效的 jdtls URI。之后 `resolveLspDocumentUri` 会安全地拒绝只有 `jdt:/...` 展示身份的 tab，但 `useLspClient` / link highlight 仍可能把它拼成伪 `file://` URI。这是 JDK 归档文件无法继续代码跳转的主要断点。
- `FileViewer` 的 tab 投影没有完整透传 `FileTabData.virtualUri`，当前部分 JDT 跳转依赖 `content.path` 的兼容兜底，字段契约不完整。
- 现有符号面板只有当前文件 `textDocument/documentSymbol`、Find Usages 和 Implementations。仓库只有 `workspace/symbol` 的方法名提示，没有实际 API、后端命令、结果解析器或搜索 UI。
- 外部结果不能直接复用通用 `lsp_request`：该命令不会记录 preauth，点击搜索结果后无法读取项目外的 `file://` 或 `jdt://` 目标。定义、实现和引用已经分别使用专用导航命令记录 preauth。
- `useLocateFileInTree`、`FilesPanel` 当前只把活动 tab 当作工作区相对路径，工作区外的 Go/Rust 文件和 JDK/Maven 归档叶子仍被送进工作区目录展开流程。外部树虽然有独立的选择状态，但没有公开定位入口。
- 外部普通文件节点使用目标环境绝对路径；归档叶子使用合成节点 id，`archivePath/entryPath` 只存在外部树的元数据侧车表。归档打开后这些字段没有进入 tab，因此无法可靠反查并定位 JDK/Maven 归档叶子。

## Requirements

### R1. Java JDK 外部源码导航

- 从 External Libraries 打开的 JDK 源码文件必须通过 jdtls 支持的查询取得与该源码身份匹配的原始 URI，并保存为 tab 的 LSP 文档 URI，使 Cmd/Ctrl-click、Go to Definition 等编辑器导航可继续工作。
- 原始 URI 必须来自 jdtls 响应，并以 `FileRef` 身份与打开的 JDK 源文件精确匹配；定义跳转打开的 JDK tab、归档树打开的 JDK tab和已有 tab 复用不能产生重复身份。
- 如果 jdtls 没有提供有效的原始 URI，系统不得把 `jdt:/...` 展示身份伪造成 `file://` 文档，也不得从缓存路径或 `src.zip` 条目自行猜造 jdtls handle/query；该 tab 保持只读并跳过 LSP 请求。
- 外部 JDK 源码仍保持只读，不得进入保存链路；现有 Java `classFileContentsSupport` 与 `includeDecompiledSources` 的稳定性配置不回退。

### R2. 跨文件符号名称搜索

- 提供一个统一的符号名称搜索入口，至少覆盖 Java 类名、Go struct 名、Rust trait 名，并复用 LSP `workspace/symbol`，禁止为语言分别实现文本扫描或语法索引。
- 搜索结果显示符号名、种类/容器信息和来源文件；用户确认结果后复用现有 `navigateToLspLocation` 打开项目内可编辑文件或项目外只读文件。
- Java `jdt://` 结果必须保留原始 URI 并走现有 `java/classFileContents` 内容通道；Go/Rust 外部文件结果必须走现有 preauth 读取和只读 tab 通道。
- 搜索结果应支持服务器返回的标准 `SymbolInformation` / `WorkspaceSymbol` 形态。没有 range 且没有已实现 resolve 消费链的结果不能伪造 `0:0` 作为跳转位置，应明确降级或隐藏。
- 搜索请求不得使用空 query 搬运整个工作区符号索引；请求必须有可控的输入边界，迟到结果不能覆盖更新的查询结果，结果展示数量受现有 palette 上限控制。为保证外部结果仍在既有 preauth FIFO 内可打开，后端至多返回 64 个不同目标 URI 的可定位结果，并明确报告截断、提示缩小 query。

### R3. Locate Current File 支持外部库

- `Files: Locate Current File` 的手动按钮和切换 tab 自动定位都必须支持：
  - Go/Rust 等外部文件系统根中的绝对文件；
  - JDK `src.zip` 与 Maven `sources.jar` 中的归档叶子。
- 工作区文件继续使用现有相对路径、祖先懒加载、选中、高亮和滚动流程；外部目标必须走外部树自己的展开、加载、选择和滚动流程，不得把外部路径交给工作区 `expandPathParents`。
- 外部文件定位目标必须是带域的结构化目标：普通外部文件按 `FileRef`/外部根匹配，归档叶子按显式 `{ archivePath, entryPath }` 匹配；禁止按 basename、字符串前缀或缓存路径猜测归档来源。
- 打开归档叶子时保存独立的归档定位元数据。`FileOrigin` 继续只负责来源展示与分类，不承担归档 entry 定位。
- 定位成功后外部行显示 active/selected 状态并滚动到目标；外部根未加载、目标不存在或加载失败时不污染工作区树状态。工作区与外部树之间切换不得残留错误的选中/高亮。

### R4. 安全、协议和性能边界

- 新增可打开外部搜索结果的后端命令必须显式记录导航目标 preauth，不能扩大通用 `lsp_request` 的副作用范围。
- LSP 原始响应继续执行现有 2 MiB IPC 上限，超限明确失败，不截断；搜索不得批量预读目标文件，点击时才读取内容。
- 外部读取继续使用现有只读、注册根/preauth、canonicalize 和目标环境执行边界；不放开 Tauri capabilities。
- 语言差异继续落在 LSP 插件数据或标准 LSP 结果，不在通用前端/后端模块新增 `languageId` 分支。

## Acceptance Criteria

- [x] 从 External Libraries 打开 JDK `java.base/java/lang/String.java` 后，编辑器取得匹配该 JDK 源文件的有效 jdtls URI，可以继续跳转到另一个 JDK 符号；整个过程中不创建 `file://<project>/jdt:/...` 伪文档。（用户真机验证通过，2026-12-22）
- [x] Java、Go、Rust 各有一个 workspace symbol 搜索回归用例：输入类名、struct 名、trait 名能显示结果；确认项目内结果可打开，确认外部结果打开为只读 tab。（协议桩/单元与接线测试覆盖；真实 server 手测待确认）
- [x] Java 搜索结果中的 `jdt://` 目标能通过 `java/classFileContents` 打开；Go/Rust 外部结果经过 preauth 后可读，通用 `lsp_request` 仍不产生 preauth。
- [x] 外部 Go/Rust 文件手动 Locate Current File 能展开 External Libraries 对应根和父目录，选中并滚动到文件；工作区目录加载器不接收外部绝对路径。（自动化 + 真实接线用例覆盖；真机待确认）
- [x] JDK/Maven 归档叶子打开后保存显式 archive locator，手动和自动 Locate Current File 能按 `{ archivePath, entryPath }` 展开并选中正确叶子；同名归档文件不会误命中。（自动化覆盖；真机待确认）
- [x] 工作区文件的现有定位、高亮、懒加载和自动定位行为保持不变；关闭自动定位时手动按钮仍可用。
- [x] 伪 JDT display path 不触发伪 LSP client/document ownership/link-highlight；普通外部 filesystem 文件仍可使用正常 `file://` LSP URI（在服务器支持时）。
- [x] 相关前端单测、Rust LSP 纯逻辑/命令测试和最终质量门禁覆盖以上边界。

## Decision

- **符号搜索范围**（用户已确认）：查询当前项目的 LSP workspace，并包含对应 Java/JDTLS、gopls、rust-analyzer 能索引到的外部库符号。服务器负责符号索引，Neeko 提供统一搜索 UI、preauth 和导航打开链。

## 子任务地图

| 子任务 | 交付物 | 依赖 |
| --- | --- | --- |
| `12-22-java-jdk-navigation` | 修正 JDK 外部源码的 LSP URI 身份与继续跳转；包含伪 URI 防护和有效 jdtls URI 解析/映射验证 | 无 |
| `12-22-workspace-symbol-search` | `workspace/symbol` 专用安全通道、结果解析和跨文件搜索 UI，覆盖项目与服务器可索引外部库 | 依赖 Java/JDT URI 身份与目标打开契约；父任务内先完成 JDK 子任务 |
| `12-22-locate-external-current-file` | Locate Current File 对外部文件系统根和 JDK/Maven 归档叶子的结构化定位 | 无；可与前两个子任务并行 |

父任务不直接实现业务代码，持有源需求、子任务关系、跨子任务验收和最终集成检查。子任务之间的执行顺序以各自 PRD/implement.md 明确的依赖为准。

## Out of Scope

- 不新增用户手动配置外部根；继续使用现有插件探针与注册表。
- 不实现全局文本搜索的外部 Scope；本任务只增加符号名称搜索。
- 不实现 Java 无源码 class 的反编译编辑或外部文件可编辑提升。
- 不把外部库目录并入工作区 watcher、工作区 `dirs` 或默认 Quick Open 索引。
- 不把 `FileOrigin` 改造成归档定位对象，不从 Java cache path 反解析 Maven/JDK 归档来源。

## 父任务完成总结（2026-12-22）

### 子任务交付

| 子任务 | 状态 | 关键交付 |
| --- | --- | --- |
| `12-22-java-jdk-navigation` | 已归档（真机验证通过） | `lsp_workspace_symbols` 专用命令 + 2 MiB/64 URI preauth；`resolveJdtUriForSource` FileRef 唯一匹配；`lspDocumentUri` 三态单点；`virtualUri` 透传 |
| `12-22-workspace-symbol-search` | 已归档 | `symbolNavStore` workspaceSymbols 模式（200ms 去抖 / 空 query 不发 IPC / 代次+query 货币性 / truncated）；`SymbolNavPalette`；`Ctrl+T` `gotoSymbol`；editor 导航端口统一确认 |
| `12-22-locate-external-current-file` | 已归档 | 结构化 `FileTreeLocateTarget`；`FileTabData.externalArchive` locator；`planExternalLocate` + 外部树 `ensureExpanded`；`useFilesPanelLocate` 分派 + 捕获阶段清选中；独立复核 4 项 Block 已修复 |

### 父任务集成检查（trellis-check 独立复核：通过，无阻断项）

- workspace/symbol 仅生产代码走专用 `lsp_workspace_symbols`，通用 `lsp_request` diff 为空、无新增 preauth。
- JDK 链路闭合：archive leaf → `resolveJdtUriForSource` → `virtualUri` → `FileViewer` → `lspDocumentUri` → `useLspClient`/definition → `classFileContents`；全仓无 `file://jdt:/...` 伪 URI 构造。
- SymbolNav 四模式统一，无通用层 `languageId` 分支；截断与 64 URI preauth 上限相容。
- Locate 三域分派唯一在 `useFilesPanelLocate`；外部目标不进入 `useDirExpansion`/`makeDirLoader`；archive locator 不写 `FileOrigin`；外部树 `selectedPath` 即高亮投影（无 active 影子状态）。
- 长期契约已同步：`.trellis/spec/backend/lsp-domain.md`、`.trellis/spec/frontend/hook-guidelines.md`、`.trellis/spec/frontend/state-management.md`、`docs/keyboard-shortcuts.md`。
- 红线：IPC 2 MiB fail-closed、FileRef 身份（红线 12）、无 languageId 分支（红线 15）、无影子副本（红线 17）、preauth 安全边界全部通过。
- 验证：`cargo test --lib lsp::` 469 passed；定向前端 18 文件 255 passed；`pnpm check:quick` 护栏 32/32、eslint/tsc/fmt/clippy 全绿（vitest related 在机器高负载下偶发无关文件 worker 启动/5s 超时，逐个单独重跑全绿）。

### 已知限制（非阻断）

- `navigateToLspLocation` 命中已有裸 tab 时不补写 `virtualUri`/`externalArchive`：definition 打开且无 locator 的 JDK 页无法 Locate（子任务 3 Out of Scope）。
- 打开 JDK 归档叶会等待 `workspace/symbol` 返回（冷启动 jdtls 可感知延迟）；同一类反复打开会重复查询，可能挤占 preauth 槽（PRD 已接受取舍）。
- workspace-symbol 失败与无结果共用空态（仅 console.error）。
- 真机待确认：Go/Rust 外部文件与 JDK/Maven 归档叶子的 Locate Current File（Windows/Linux/macOS 实机）、Go/Rust 真实 LSP server 的 workspace symbol 覆盖范围。
- `ExternalNodeKind` 的 `archiveModule` 变体为改动前既有死变体（未处理）。
