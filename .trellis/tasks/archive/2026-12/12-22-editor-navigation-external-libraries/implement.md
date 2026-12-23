# Implement：跨子任务顺序与集成验收

父任务不直接实施产品代码；各子任务各自完成 Red → Green → Refactor、测试与收尾。子任务 1 先行；它的 workspace-symbol 命令和 JDT URI 契约稳定后子任务 2 开始；子任务 3 可与子任务 1/2 并行。

## 子任务 1：Java JDK 外部源码导航身份

- 先补 workspace-symbol 后端/API 命令和 URI 提取的失败测试：项目/语言桶授权、最大 URI 目标集、2 MiB fail-closed、null/非法结果、无 range 处理。
- 用 jdtls workspace-symbol 结果为 JDK archive leaf 解析原始 jdt URI，并按 FileRef 精确匹配；增加无法匹配和多结果时不伪造 URI 的测试。
- 透传 `FileTabData.virtualUri`；统一编辑器 LSP client/link probe 的 URI resolver，证明 rawless `jdt:/` 不发送伪请求，普通 fs URI 与有效 jdt URI 不回归。
- 检查已存在 tab 的 URI 补齐/复用路径，防止第二次打开仍留下 rawless tab。
- 在真实 Java/JDK 项目中手动验证：打开 String.java 后继续跳到 JDK 目标；无可用 JDK/jdtls 环境则在子任务总结明确记录。

## 子任务 2：跨文件符号搜索

- 依赖子任务 1 的 `lsp_workspace_symbols` 类型/API/preauth 合约；先为 SymbolNav 增加 workspace-symbol 模式、超时结果代次、空 query 与无 range 规则测试。
- 将查询入口接入现有 shortcut registry（默认 Ctrl+T）和 SymbolNav palette；query debounce，空 query 不请求，迟到响应不覆盖当前结果。
- 结果显示名称、kind/container、路径；确认时复用 `navigateToLspLocation`。测试项目内打开、Go/Rust 外部只读打开、JDT `java/classFileContents` 打开，以及截断提示。
- 手动验证 Java 类、Go struct、Rust trait 搜索；记录各服务器是否包含其索引到的外部库结果。没有实际服务器环境时如实标注。

## 子任务 3：Locate Current File 外部库支持

- 新增结构化 locate target 与 archive locator 类型测试；先确认工作区路径在 worktree/主仓下仍保持原样。
- 打通 `openExternalReadOnlyFile` 的 archive locator 参数与 FileTabData/FileViewer 透传；定位时不从 JDT identity、cache path 或 basename 反推归档条目。
- 外部树实现 filesystem 和 archive 两类懒加载定位，接入 FilesPanel 手动按钮、tab-switch 自动定位、active/selected 行投影与列表滚动；workspace target 保持原 loader。
- 测试外部根内普通 Go/Rust 文件、JDK archive leaf、Maven source archive leaf、同名文件异根、不在快照、列举失败、自动定位设置关闭，以及 workspace → external → workspace 切换。
- 手动验证外部树中的 Go/Rust 文件、JDK 与 Maven 源码叶子定位；无法实机时明确记录限制。

## 父任务集成检查

1. 查验三个 child PRD AC 的实现证据与测试结果，确认 workspace symbol UI 只调用专用 IPC、通用 `lsp_request` 没有新增 preauth 副作用。
2. 用真实 URI/身份链检查 JDK：归档 leaf → 有效 `virtualUri` → `useLspClient` → definition → `classFileContents` / 目标 tab；确保没有任何 `file://jdt:/...`。
3. 检查 SymbolNav 对 Java、Go、Rust 的统一结果类型与 UI 语义，不新增通用层按 languageId 分支；确认 workspace-symbol 结果截断和 preauth 数量相容。
4. 复核 Locate Current File 的三种 target dispatch；外部目标没有进入 `useDirExpansion`/workspace loader，归档 locator 未写入 `FileOrigin`。
5. 同步 `.trellis/spec/backend/lsp-domain.md`、相关 frontend navigation/file-tree spec 中新增长期契约；核对跨栈/安全/IPC 2 MiB 边界。
6. 所有子任务完成后由父任务执行最终 `pnpm check:quick`（只收尾跑一次）并进行跨层 diff review；不提交代码。

## 风险与回滚点

- jdtls workspace-symbol 是否返回可精确匹配的 JDK URI 是 R1 的关键实机证据；无法匹配时不得发伪 URI，应暂停该子任务并更新设计/PRD后再实现替代的权威 jdtls URI 解析机制。
- workspace symbol 有 2 MiB 响应预算与 64 个 preauth URI 上限；所有可点击项必须属于返回的授权集合，截断可见且 query 可继续收窄。
- Maven sources jar 的显示 archive 与实际 sibling 源码归档可能不同；locator 必须指向树中可定位的 archive 节点，读取仍由后端 `effective_archive` 处理。
- 子任务 3 只扩展外部树读/定位路径；若改动开始把外部内容写进 workspace dirs 或 watcher，先停下并修订设计。
