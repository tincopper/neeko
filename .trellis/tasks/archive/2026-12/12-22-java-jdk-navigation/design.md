# Design：Java JDK LSP URI 身份与 workspace-symbol 安全通道

## Scope

本子任务交付 `workspace/symbol` 的专用后端/API 基础，并用该协议把 External Libraries JDK source tab 映射到 jdtls 原始 URI；不实现搜索 palette。

## Workspace symbol command

- 后端命令 `lsp_workspace_symbols(project_path, language_id, query)`：query trim 后不得为空；确保 LSP session，不构造当前文档 URI、不触发 didOpen；通过 `send_request_async(..., "workspace/symbol", {query})` 请求服务器。
- 结果只保留 array 中结构合法且含 `{name, kind, location:{uri, range}}` 的 SymbolInformation/WorkspaceSymbol。无 range 结果暂不支持，不能声明/实现以外的 resolve 能力。
- 先对完整原始 JSON 做 `enforce_raw_response_bytes("workspace/symbol", result)`；再按服务器返回顺序选取最多 64 个不同目标 URI 的可定位 symbol，调用现有 `record_navigation_targets`。返回 `{ symbols, truncated }`；`truncated=true` 表示 URI 或本地 palette 上限会隐藏后续结果，用户应缩小 query。
- command 本身只做参数门控、调 manager 与响应封装；URI 收集、去重/上限及 DTO 转换用可单测纯函数。
- Rust command 注册、API wrapper 和 TypeScript DTO 都在本任务内完成；`lsp_request` 不变。

## JDK URI resolution

- 对 JDK cache path，已有 `sourceIdentityOf` 会把 `<jdk-cache>/<module>/<pkg>/<Class>.java` 转成 jdt `FileRef` identity。查询使用无扩展名 class name；响应 URI 解析为 `FileRef` 后，只接受与目标 JDT identity `sameFile` 的 `jdt://` 项。
- 结果没有唯一精确匹配时返回 `null`，不改写 display identity、不退回物理 cache path 的 `file://`。
- `useExternalLibrariesTree.openFile` 在打开 cache tab 前请求该 resolver；命中时把 `virtualUri` 传给 `openExternalReadOnlyFile`。该 URI 已由专用命令加入 preauth。
- `openExternalReadOnlyFile` 在新增 tab 时写 `virtualUri`；如果复用已存在 tab且新 URI 可用，允许只补写 `virtualUri`（不替换 content、不递增 content revision），再激活 tab。
- `FileViewer.tabToFileTab` 透传 `virtualUri`。

## Editor URI resolver

- 将 LSP 文档 URI 的三态判据做成不依赖 React hook 的纯函数：原始 `virtualUri`/`tabLspDocumentUri` 优先；JDT display identity 无原始 URI返回 null；普通 fs path 才用 `toFileUri`。
- `useLspClient` 与 link-highlight 使用同一 resolver。URI 为 null/空串时不 acquire client、不 claim document、不建 link-highlight extension。
- `useLspNavigation.resolveLspDocumentUri` 复用该纯判据，保持现有 navigation 守卫，避免三处产生不同的 URI 形态。

## Security and bounds

- preauth 只包含服务器 workspace-symbol 响应实际给出的 URI；前端传任意 URI 仍不可读。
- 最大返回 64 distinct URI 是当前 `MAX_URIS_PER_SESSION` 的上限配合；不提高授权表容量。后台不得为搜索项预读内容。
- 超过 2 MiB 的原始响应 fail closed；控制性 64 URI 筛选不等价于截断半份 JSON，因为原始响应预算先检查。

## Test layers

- Rust pure functions：WorkspaceSymbol 提取、range/uri 校验、URI 去重与 64 上限、truncated、preauth 目标完整。
- API wrapper：命令与参数、DTO 形态。
- Java tree/open flow：JDK identity query、唯一匹配写入 virtualUri、无/多义候选不写 URI。
- FileViewer / editor resolver / LSP client：字段透传、display-only JDT no-op、原始 JDT 与普通 file URI 正常。
- 真机或集成 jdtls：搜索返回的 JDK URI 与 JDK source tab 的 `FileRef` 匹配并能进行后续 definition。
