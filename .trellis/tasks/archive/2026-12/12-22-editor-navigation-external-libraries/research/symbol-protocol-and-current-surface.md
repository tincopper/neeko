# 符号协议与现有 SymbolNav 面调查

## 结论

1. **当前文件定位**应复用 `textDocument/documentSymbol`。现有 `SymbolNav` 已有这条链：编辑器快捷键 → `openStructure` → 通用 `lspRequest` → `flattenDocumentSymbols` → `SymbolNavPalette`。
2. **跨文件/外部库按名称搜索**应使用标准 `workspace/symbol`。它的参数是 `{ query: string }`，结果是 `SymbolInformation[] | WorkspaceSymbol[] | null`，语义覆盖 Java 类名、Go struct、Rust trait 等语言符号，不需要为三种语言各写一条协议。
3. 现仓库只有 `lspMethodLabel('workspace/symbol')` 的展示映射，没有实际调用、前端 API wrapper、后端专用命令、结果解析器或 UI 入口。
4. 现有 `documentSymbols.ts` 不能直接作为 workspace symbol 解析器：它能解析 `SymbolInformation` 的 `location.range`，但 `workspace/symbol` 还允许 `WorkspaceSymbol.location` 只有 `{ uri }`；此外当前结构列表默认假设所有结果属于当前文件。

## 现有调用链

### 单文件结构

- [`src/features/editor/hooks/useLspNavigation.ts:179`](../../../../src/features/editor/hooks/useLspNavigation.ts#L179) `runFileStructure` 从当前编辑器取得 `projectPath`、`languageId`、LSP URI，并调用 `useSymbolNavStore.openStructure`。
- [`src/features/symbol-nav/store/symbolNavStore.ts:22`](../../../../src/features/symbol-nav/store/symbolNavStore.ts#L22) `SymbolNavMode` 只有 `structure | findUsages | implementations`。
- [`src/features/symbol-nav/store/symbolNavStore.ts:186`](../../../../src/features/symbol-nav/store/symbolNavStore.ts#L186) `openStructure` 直接调用 [`lspRequest`](../../../../src/features/lsp/api/lspApi.ts#L47) 的 `textDocument/documentSymbol`，参数只有 `textDocument.uri`。
- [`src/features/symbol-nav/documentSymbols.ts:92`](../../../../src/features/symbol-nav/documentSymbols.ts#L92) `flattenDocumentSymbols` 同时接受层级 `DocumentSymbol[]` 和扁平 `SymbolInformation[]`；层级结果优先 `selectionRange`，并保留 `depth`。
- [`src/features/symbol-nav/store/symbolNavStore.ts:206`](../../../../src/features/symbol-nav/store/symbolNavStore.ts#L206) 结果在前端展开后最多保留前 200 项，`SymbolNavPalette` 做本地 fuzzy 过滤。
- [`src/features/editor/hooks/lspKeymapAssembly.ts:24`](../../../../src/features/editor/hooks/lspKeymapAssembly.ts#L24) 结构快捷键与定义、引用一起装配进 CodeMirror 的 `Prec.high` keymap。

### 现有引用与实现

- 引用使用 [`lspFindReferences`](../../../../src/features/lsp/api/lspApi.ts#L198) 和后端 [`lsp_find_references`](../../../../src-tauri/src/lsp/commands.rs#L791)，因为它需要外部目标 preauth。
- 实现使用 [`lspGoToImplementation`](../../../../src/features/lsp/api/lspApi.ts#L175) 和后端 [`lsp_go_to_implementation`](../../../../src-tauri/src/lsp/commands.rs#L741)。Rust 反向查找通过插件数据决定 `definition` 打在 `impl X for Y` 的 trait 名上，见 [`src/features/lsp/hierarchy/reverseQuery.ts:62`](../../../../src/features/lsp/hierarchy/reverseQuery.ts#L62)。
- 这两条是“当前位置已有符号”的关系查询；它们不能替代用户输入名称后的工作区级符号搜索。

## `workspace/symbol` 当前状态

- [`src/features/lsp/hooks/lspClientManager.ts:97`](../../../../src/features/lsp/hooks/lspClientManager.ts#L97) 仅把 `workspace/symbol` 映射成错误提示名 `Workspace Symbol Search`。
- 全仓没有 `lspRequest(..., 'workspace/symbol', ...)` 调用，也没有 `workspaceSymbol` API、`WorkspaceSymbol` DTO 或命令注册。
- [`src/features/action-menu/actionRegistry.ts:17`](../../../../src/features/action-menu/actionRegistry.ts#L17) 的静态命令列表只有文件、终端、IDE、Library 等动作，没有 File Structure、Find Usages 或 Workspace Symbol；命令面板目前不能触发编辑器 LSP 导航。
- [`src/shared/hooks/useKeyboardShortcuts.ts:48`](../../../../src/shared/hooks/useKeyboardShortcuts.ts#L48) 的 `GLOBAL_ACTION_IDS` 只处理全局动作。`fileStructure`、`findReferences`、`gotoImplementation` 在编辑器 keymap 中处理，不属于全局快捷键。
- [`src/shared/utils/shortcutRegistry.ts:171`](../../../../src/shared/utils/shortcutRegistry.ts#L171) 已注册 `fileStructure`（Ctrl+F12）、`findReferences`、`gotoImplementation`，但没有“Go to Symbol”或“Workspace Symbol”动作。

## 协议依据

官方 LSP 3.17：

- [`textDocument/documentSymbol`](https://microsoft.github.io/language-server-protocol/specifications/lsp/3.17/specification/#textDocument_documentSymbol)：参数是 `DocumentSymbolParams { textDocument }`；返回 `DocumentSymbol[] | SymbolInformation[] | null`。层级 `DocumentSymbol` 是当前文件结构，扁平 `SymbolInformation[]` 不应被用来反推层级。
- [`workspace/symbol`](https://microsoft.github.io/language-server-protocol/specifications/lsp/3.17/specification/#workspace_symbol)：参数 `WorkspaceSymbolParams { query: string }`，允许空 query；返回 `SymbolInformation[] | WorkspaceSymbol[] | null`，并支持 partial result / work-done progress。
- 官方也定义了 `WorkspaceSymbol.location` 可以是完整 `Location`，或只含 URI 的对象（是否允许无 range 取决于 `workspace.symbol.resolveSupport`）。当前 Neeko 没有 workspace symbol resolve 消费实现，因此不应声明该能力，也应优先要求结果带 range，或者对无 range 结果给出不可定位的明确降级。

## 对 Java / Go / Rust 目标的判断

| 目标 | 适合的协议 | 当前文件结构 | 外部库搜索 | 备注 |
| --- | --- | --- | --- | --- |
| Java 类名 / 方法 | `documentSymbol` / `workspace/symbol` | 已支持前者 | 缺后者 | JDTLS 外部类目标可能是 `jdt://`，需要复用现有 class-file 读取链 |
| Go struct / method | `documentSymbol` / `workspace/symbol` | 已支持前者 | 缺后者 | gopls 的 workspace index 是服务器职责，不应由 Neeko 扫文件后自行解析 Go |
| Rust trait / impl | `documentSymbol` / `workspace/symbol`；关系跳转仍用 definition/implementation | 已支持前者 | 缺后者 | rust-analyzer 语言差异已落插件数据，符号搜索也应保持协议通用 |

推荐复用链：`workspace/symbol` → 统一 `WorkspaceSymbol`/`SymbolInformation` 归一模型 → `SymbolNavPalette` 展示 → 统一 `navigateToLspLocation` 打开结果。不要为 Java、Go、Rust 增加语言名分支或手写源码索引。

## 设计边界

- `documentSymbol` 是当前文档结构，适合 Ctrl+F12 和层级 lens；不要把它扩展成“全工作区搜索”。
- `workspace/symbol` 的 query 应由服务器过滤；前端 fuzzy 过滤只能作为展示层二次过滤，不能先拉空 query 再把整个索引搬进 IPC。
- 结果条目至少应保存 `name`、`kind`、`containerName`、`uri`、`range`（若存在），并标记结果是否可定位；现有 `FlatSymbol` 缺少 URI，不宜直接复用为全局结果类型。
- 当前 `SymbolNavPalette` 的三种 mode 可以扩展一个 `workspaceSymbols` mode，但外部搜索应保留“来源文件/容器名/符号种类”的描述，避免 Java 同名类、Go 同名 struct、Rust 多 crate trait 无法区分。
