# 命令、快捷键与性能约束调查

## 当前注册与入口缺口

### Tauri command 注册

[`src-tauri/src/lib.rs:486`](../../../../src-tauri/src/lib.rs#L486) 的 `neeko_invoke_handler!` 已注册：

- `lsp_request`
- `lsp_go_to_definition`
- `lsp_go_to_implementation`
- `lsp_find_references`
- `lsp_read_preauthorized_file`
- `lsp_read_class_file_contents`

没有 `workspace/symbol` 专用命令。若采用专用命令，必须同时补齐 Rust handler、`src/features/lsp/api/lspApi.ts` wrapper、注册清单和相应归一测试。

### 快捷键

- [`src/shared/utils/shortcutRegistry.ts:131`](../../../../src/shared/utils/shortcutRegistry.ts#L131) 已注册 Find References；
- [`src/shared/utils/shortcutRegistry.ts:171`](../../../../src/shared/utils/shortcutRegistry.ts#L171) 已注册 File Structure（Ctrl+F12）；
- [`src/shared/utils/shortcutRegistry.ts:181`](../../../../src/shared/utils/shortcutRegistry.ts#L181) 已注册 Go to Implementation；
- [`src/shared/utils/shortcutRegistry.ts:208`](../../../../src/shared/utils/shortcutRegistry.ts#L208) 的 Command Palette 是唯一现有全局命令面板快捷键；
- [`src/features/editor/hooks/lspKeymapAssembly.ts:39`](../../../../src/features/editor/hooks/lspKeymapAssembly.ts#L39) 将当前文件结构、引用、定义等编辑器动作装入 CodeMirror keymap；
- [`src/shared/hooks/useKeyboardShortcuts.ts:48`](../../../../src/shared/hooks/useKeyboardShortcuts.ts#L48) 的 `GLOBAL_ACTION_IDS` 不包含这些编辑器级 LSP 动作。

当前没有 `gotoSymbol` / `workspaceSymbol` shortcut。建议新增动作时沿用 File Structure 的编辑器 keymap 入口，让快捷键在代码编辑器内取得当前项目和语言；如果还要支持没有编辑器焦点的搜索，则需要单独定义 active project/session 的命令语义，不能直接把 CodeMirror 回调搬到全局 handler。

### Command Palette

[`src/features/action-menu/actionRegistry.ts:17`](../../../../src/features/action-menu/actionRegistry.ts#L17) 的静态动作只包含文件、终端、浏览器、IDE、Library 等动作，未注册 File Structure、Find Usages 或 Workspace Symbol。Command Palette 的 `ActionContext` 也只有项目、tab、agent、最近文件等上下文，见 [`src/features/action-menu/types/actionMenu.ts`](../../../../src/features/action-menu/types/actionMenu.ts)。

因此，若需求明确要求“命令面板可用”，需要新增一个 action registry item，并通过 context 或编辑器命令端口获取当前编辑器 URI/坐标。单纯添加 shortcut registry 条目不会让 Command Palette 出现该命令。

## IPC 响应大小

### 现有硬上限

- [`src-tauri/src/lsp/types.rs:59`](../../../../src-tauri/src/lsp/types.rs#L59) `LSP_RESPONSE_MAX_BYTES = 2 * 1024 * 1024`。
- [`src-tauri/src/lsp/types.rs:66`](../../../../src-tauri/src/lsp/types.rs#L66) `enforce_response_bytes` 超限直接失败，不截断；错误文案要求调用方收窄查询。
- [`src-tauri/src/lsp/commands.rs:900`](../../../../src-tauri/src/lsp/commands.rs#L900) `enforce_raw_response_bytes` 为原始 LSP `Value` 提供同一预算门。
- [`src-tauri/src/lsp/commands.rs:96`](../../../../src-tauri/src/lsp/commands.rs#L96) 通用 `lsp_request` 对序列化结果执行预算检查。
- [`src-tauri/src/lsp/commands.rs:791`](../../../../src-tauri/src/lsp/commands.rs#L791) 引用命令已经在原样转发前调用同一预算门。

workspace symbol 不能空 query 后把整个工作区符号索引通过 JSON IPC 搬到前端。协议允许空 query，但 Neeko 的 IPC 契约不适合无界结果。产品层应采用：

1. 输入至少一个或两个有效字符后再请求；
2. query 变化 debounce，并取消/淘汰过时请求；
3. 后端仍保留 2 MiB fail-closed 保护；
4. 结果在前端再限制展示数量（现有 `SymbolNav` 是前 200 项的模式），并展示“结果过多，请继续输入”的状态；
5. 不把 2 MiB 限制改为静默截断，也不绕过 Tauri IPC 改为更大的 JSON。

### Partial results 的限制

官方 [`workspace/symbol`](https://microsoft.github.io/language-server-protocol/specifications/lsp/3.17/specification/#workspace_symbol) 支持 `PartialResultParams` 和 `$/progress` partial result。当前 Neeko 的 `lspRequest` / Tauri command 返回一个最终 `Value`，没有 workspace-symbol 专用 partial result 事件或分页协议；不能假设服务器的部分结果会自动变成可消费的分页流。第一版应把搜索 query 收窄和 2 MiB 失败作为边界，后续若要大仓库渐进结果，需另设计事件/流协议。

## 请求超时与服务器负载

- [`src/features/lsp/hooks/lspClientManager.ts:74`](../../../../src/features/lsp/hooks/lspClientManager.ts#L74) 通用 LSP 客户端超时是 15 秒。
- [`src/features/lsp/hooks/lspClientManager.ts:76`](../../../../src/features/lsp/hooks/lspClientManager.ts#L76) 超时由插件 extension map 的 `requestTimeoutMs` 覆盖，不得按 `languageId` 在前端写分支。
- [`src-tauri/src/lsp/plugin/builtins/java.rs`](../../../../src-tauri/src/lsp/plugin/builtins/java.rs) 与 [`rust_lang.rs`](../../../../src-tauri/src/lsp/plugin/builtins/rust_lang.rs) 已声明 120 秒级冷启动请求预算；Go 插件保持通用预算。
- `.trellis/spec/backend/lsp-domain.md` 的冷启动调查记录：`documentSymbol` 暖态很快，`workspace/symbol` 在实测中约 0.60 秒，但 rust-analyzer 首次重型语义请求可能远超通用预算；预算来自插件数据，不能为 workspace symbol 再写 Java/Go/Rust 分支。
- [`src-tauri/src/lsp/manager.rs:1327`](../../../../src-tauri/src/lsp/manager.rs#L1327) 的 `send_request_async` 是用户请求通道，失败策略可能重启会话；workspace symbol 若由用户显式触发可使用同一用户意图通道。后台 lens 之类的查询才应使用无副作用的 `send_request_observed`/通用查询策略。

## 请求参数与会话行为

- [`src-tauri/src/lsp/commands.rs:96`](../../../../src-tauri/src/lsp/commands.rs#L96) 先从 `textDocument/uri` 取文档并确保 session；workspace symbol 只有 `{ query }`，因此不会误触发某个当前文档的 didOpen。
- 同一命令仍会按项目环境绑定 Local/WSL/SSH 并经 LSP manager 发到正确目标，前端不应另做 shell/路径分流。
- [`node_modules/@codemirror/lsp-client/src/client.ts:391`](../../../../node_modules/@codemirror/lsp-client/src/client.ts#L391) 提供通用 `client.request(method, params)`，但当前 Neeko 的 workspace 级符号 UI 使用的是 `lspRequest` API wrapper；不要从组件直接拿 CodeMirror client 或绕过 `api/` 导入防火墙。
- CodeMirror 默认 client capabilities [`client.ts:27`](../../../../node_modules/@codemirror/lsp-client/src/client.ts#L27) 包含 definition、implementation、references 等 textDocument 能力，但没有 workspace symbol resolve 能力。新增能力声明必须和实际 resolve 消费实现同时出现，遵守红线 14。

## 推荐的最小命令链

```text
快捷键 / Command Palette action
  → editor 或 active-workspace hook 取得 projectPath + languageId
  → lspApi.lspWorkspaceSymbols(query)
  → Tauri lsp_workspace_symbols
  → ensure session → workspace/symbol(query)
  → 记录所有返回 URI 到既有 preauth 桶
  → enforce_raw_response_bytes(2 MiB)
  → 前端归一 SymbolInformation / WorkspaceSymbol
  → SymbolNavPalette（本地二次过滤，最多展示 200）
  → navigateToLspLocation（普通 file:// / jdt://，只读 + origin）
```

这个命令仅解决“搜索结果对外部目标可读”的授权边界；打开文件、导航历史、只读标记、`jdt://` 内容读取和来源徽标都复用既有 editor/LSP 链路。

## 额外性能风险

- workspace symbol 每次响应记录多个 URI，会消耗现有 64 条 preauth FIFO。必须在用户确认或请求结果阶段记录一次，而不是每个列表渲染/过滤动作重复记录。
- 结果列表的本地过滤不能触发再次 IPC；应缓存当前 query 的结果并在输入变化时用 request generation / cancellation 丢弃迟到响应。
- 不要对每一个 workspace symbol 预读内容。现有 definition/implementation 会预读首个目标 512 KiB；全局符号搜索应像 `lsp_find_references` 一样只记账 URI，点击时按需读取，避免一次搜索造成大量远程/磁盘 I/O。
- Java `jdt://` 目标内容必须点击时按需调用 `java/classFileContents`，不能把类文件内容批量塞进搜索响应。
