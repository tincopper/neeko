# 外部库符号结果的 preauth 与只读打开调查

## 结论

1. 外部文件的只读打开链已经存在且可复用：`navigateToLspLocation` → `resolveNavigationTargetContent` → 项目内读取或 LSP preauth 读取；`jdt://` 单独走 `java/classFileContents`。
2. **通用 `lsp_request` 不会记录 preauth**。它适合只消费结果的后台查询和当前文件 `documentSymbol`，不适合直接作为“可点击的外部符号搜索”命令。
3. workspace symbol 结果本身包含导航 URI。若 Java/Go/Rust 外部库搜索允许点击打开，必须让这些 URI 进入同一份 session + language 的 preauth 表。现有实现没有这条路径。
4. 因此建议新增一个薄的专用后端命令（例如 `lsp_workspace_symbols`），内部复用 `lsp_request` 使用的 session / manager 请求能力，但在返回前调用通用的 navigation-target URI 记账逻辑，并经过原始响应字节预算。它不需要新的文件读取协议，也不需要为语言分别写命令。

## 已有只读打开链

### 跳转目标统一入口

- [`src/features/editor/utils/navigateToLspLocation.ts:36`](../../../../src/features/editor/utils/navigateToLspLocation.ts#L36) 是跨文件 LSP 目标的唯一打开入口。它把 `jdt://` 映射为可展示的 `jdt:/...` 路径，把普通 `file://` 交给 `fromFileUri`，并用 `FileRef` 做同文件判断。
- [`src/features/editor/utils/navigateToLspLocation.ts:101`](../../../../src/features/editor/utils/navigateToLspLocation.ts#L101) 先建立 `NavigateGoal`；新 tab 创建时复用同一目标状态模型。
- [`src/features/editor/utils/navigateToLspLocation.ts:123`](../../../../src/features/editor/utils/navigateToLspLocation.ts#L123) 调用 `resolveNavigationTargetContent`，并将结果的 `readOnly`、`origin`、`virtualUri` 写入 tab。
- [`src/features/editor/utils/resolveNavigationTarget.ts:30`](../../../../src/features/editor/utils/resolveNavigationTarget.ts#L30) 以 `isJdtUri` 或项目根边界判定外部目标；外部目标强制只读，并通过外部根快照推导来源标识。

### 内容读取分流

- [`src/features/lsp/api/definitionTarget.ts:77`](../../../../src/features/lsp/api/definitionTarget.ts#L77) `loadDefinitionTargetContent`：
  - 项目内普通 URI 先走 `readFileContent`；
  - 普通项目外 URI 失败后走 [`lspReadPreauthorizedFile`](../../../../src/features/lsp/api/lspApi.ts#L385)；
  - `jdt://` 不当作路径读取，而走 [`lspReadClassFileContents`](../../../../src/features/lsp/api/lspApi.ts#L403)；
  - 失败统一映射为不可用/读取失败。
- [`src/features/editor/utils/resolveNavigationTarget.ts:78`](../../../../src/features/editor/utils/resolveNavigationTarget.ts#L78) 将外部目标或 preauth 读取结果标记为 `readOnly`，并在有外部根快照时写入 `origin`。
- `navigateToLspLocation` 会把普通外部文件和 `jdt://` 目标都交给同一套目标 tab 创建流程；只需输入合法的 `LspLocation` 和授权 URI，不应另造“符号搜索打开器”。

## preauth 的现有安全边界

### 后端记录规则

- [`src-tauri/src/lsp/preauth.rs:19`](../../../../src-tauri/src/lsp/preauth.rs#L19) 每个 `(project, language)` session 最多保存 64 个 URI，重复 URI 刷新到队尾，超出 FIFO 淘汰。
- [`src-tauri/src/lsp/preauth.rs:55`](../../../../src-tauri/src/lsp/preauth.rs#L55) `is_authorized` 同时校验项目和语言桶；前端不能凭 URI 跨项目/跨语言读取。
- [`src-tauri/src/lsp/preauth.rs:63`](../../../../src-tauri/src/lsp/preauth.rs#L63) 单个 preauth 文件读取上限是 512 KiB。

### 哪些命令会记录

- [`src-tauri/src/lsp/commands.rs:667`](../../../../src-tauri/src/lsp/commands.rs#L667) `lsp_go_to_definition` 在返回前调用 `record_navigation_targets`。
- [`src-tauri/src/lsp/commands.rs:741`](../../../../src-tauri/src/lsp/commands.rs#L741) `lsp_go_to_implementation` 同样记录项目外实现目标。
- [`src-tauri/src/lsp/commands.rs:791`](../../../../src-tauri/src/lsp/commands.rs#L791) `lsp_find_references` 是同族专用命令，记录所有引用 URI；这就是 Find Usages 能打开项目外引用的原因。
- [`src-tauri/src/lsp/commands.rs:96`](../../../../src-tauri/src/lsp/commands.rs#L96) 通用 `lsp_request` 只发送请求和检查响应大小，不调用 `record_navigation_targets`。
- [`src-tauri/src/lib.rs:486`](../../../../src-tauri/src/lib.rs#L486) 的 `neeko_invoke_handler!` 已注册上述三种专用导航命令，但没有 workspace symbol 命令。

### 对 workspace symbol 的直接影响

如果直接从前端调用现有 `lspRequest(projectPath, languageId, 'workspace/symbol', { query })`：

1. 项目内结果可以通过普通文件读取打开；
2. 项目外 `file://` 结果在点击时只能依赖 `lsp_read_preauthorized_file`，但 URI 从未被记录，因此被拒绝；
3. `jdt://` 结果在点击时只能依赖 `lsp_read_class_file_contents`，同样因没有 preauth 被拒绝；
4. 用户会看到搜索结果，却无法打开 JDK、Maven、Go module cache 或 Cargo registry 中的目标。

这与现有 [`src/features/lsp/api/lspApi.ts:169`](../../../../src/features/lsp/api/lspApi.ts#L169) 对实现跳转的注释一致：项目外结果不能退回通用 `lspRequest`，因为通道不记账。

## 是否需要专用后端命令

### 推荐：需要一个“workspace symbol 导航”专用命令

建议命令职责：

1. 接收 `project_path`、`language_id`、`query`；
2. 确保语言会话存在，但没有 `textDocument/uri` 时不要伪造 didOpen；
3. 调用 LSP `workspace/symbol`；
4. 从 `SymbolInformation[]` / `WorkspaceSymbol[]` 结果提取目标 URI，去重后写入现有 preauth 表；
5. 用现有 `enforce_raw_response_bytes` 拒绝超过 2 MiB 的原始结果；
6. 原样返回服务器结果，前端归一化并通过既有 `navigateToLspLocation` 打开。

这与 `lsp_find_references` 的语义同构，差别只是参数为名称 query，结果可能使用 `WorkspaceSymbol` 结构。命令层仍应保持薄，URI 提取/归一和响应组装放在 LSP domain 的纯函数或 manager/service 中。

### 不建议：把所有 `lsp_request` 结果都自动 preauth

这会扩大安全边界：现有设计明确让通用请求不产生外部读取授权，避免任意 LSP 方法返回的 URI 都变成可读白名单。workspace symbol 若需要外部打开，应新增明确的协议语义命令，而不是修改通用 `lsp_request` 的副作用。

## `jdt://` 与无 range 结果

官方 LSP 3.17 的 [`workspace/symbol` response](https://microsoft.github.io/language-server-protocol/specifications/lsp/3.17/specification/#workspace_symbol) 允许 `WorkspaceSymbol.location` 是完整 `Location`，也允许只有 URI 的 `{ uri }`，取决于客户端是否声明 `workspace.symbol.resolveSupport`。

当前 Neeko：

- [`src/features/lsp/types.ts`](../../../../src/features/lsp/types.ts) 的 `LspLocation` 要求 `range`；
- [`src/features/symbol-nav/documentSymbols.ts:101`](../../../../src/features/symbol-nav/documentSymbols.ts#L101) 只接受有 range 的 `location`；
- [`node_modules/@codemirror/lsp-client/src/client.ts:27`](../../../../node_modules/@codemirror/lsp-client/src/client.ts#L27) 的默认 `clientCapabilities` 没有 workspace symbol resolve 声明；
- [`src-tauri/src/lsp/commands.rs:998`](../../../../src-tauri/src/lsp/commands.rs#L998) 已有 `jdt://` class-file 内容请求，且要求 URI 已在 preauth 表中。

因此搜索结果模型应优先支持带 range 的 `Location`。若未来要支持无 range 的 `WorkspaceSymbol`，必须在同一 diff 内实现 `workspace/symbol/resolve` 的消费链并声明能力；否则只能显示不可精确定位的条目，不能伪造 `0:0` 作为真实落点。

## 外部根能力与符号搜索的关系

- Go、Rust、Java 的外部根探针已由插件数据声明，见 [`src-tauri/src/lsp/plugin/builtins/go.rs`](../../../../src-tauri/src/lsp/plugin/builtins/go.rs)、[`rust_lang.rs`](../../../../src-tauri/src/lsp/plugin/builtins/rust_lang.rs)、[`java.rs`](../../../../src-tauri/src/lsp/plugin/builtins/java.rs)。
- 外部根快照/文件树/Quick Open 能证明“文件可列举并可只读打开”，但不会产生符号索引。当前 [`src/features/quick-open/fileIndexLoader.ts`](../../../../src/features/quick-open/fileIndexLoader.ts) 只调用 `lspListExternalRootFiles`，不解析类、struct 或 trait。
- 因此 workspace symbol 应让 Java/gopls/rust-analyzer 使用自己的工作区索引，外部根快照只负责打开后的来源标签和缺失 hint，不应由 Neeko 扫外部文件并自行解析符号。
