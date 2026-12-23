# 增加跨文件 LSP 符号搜索

> 子任务：父任务 `12-22-editor-navigation-external-libraries`。依赖子任务 `12-22-java-jdk-navigation` 的专用 workspace-symbol IPC/API、preauth 与 JDT URI 身份契约。

## Goal

在代码编辑器中搜索当前项目及 LSP 能索引到的外部库符号，并统一跳转 Java 类名、Go struct、Rust trait 等符号。

## Requirements

- R2.1 复用标准 LSP `workspace/symbol` 和子任务 1 的 `lsp_workspace_symbols` 专用安全通道；不按语言实现文件扫描、解析器或独立索引。
- R2.2 从代码编辑器提供 `Go to Symbol` 入口，默认 `Ctrl+T` 并接入现有 shortcut registry；复用 `SymbolNavPalette`，支持输入、键盘选择、确认跳转、取消。
- R2.3 非空 query debounce；空 query 不发送请求；过时请求结果不能覆盖最新 query。列表展示符号名称、kind/container 和源文件路径，最多显示 200 项；后端 URI 截断时给出缩小 query 提示。
- R2.4 仅显示有有效 URI 与 range 的结果；不支持 `workspace/symbol/resolve` 的无 range 项不得伪造 `0:0` 跳转位置。
- R2.5 项目内结果通过统一导航链打开；Go/Rust 外部库结果经 preauth 打开为只读 tab；Java JDT URI 原样交给 `navigateToLspLocation` 并经 `java/classFileContents` 打开。
- R2.6 搜索当前 LSP workspace，包括其服务器可见的外部库符号；符号索引/依赖可见性由对应 LSP server 决定。

## Acceptance Criteria

- [ ] Java 输入类名、Go 输入 struct 名、Rust 输入 trait 名时能显示对应 workspace-symbol 结果（以协议桩/语言级测试覆盖，并尽可能用真实 server 手测）。
- [ ] 快捷键按配置打开搜索 palette；空 query 不发 IPC，输入变化有 debounce，迟到响应不能覆盖新结果。
- [ ] 项目内 symbol 选择复用当前导航链并落在准确的行列；无 range 结果不可跳转且不出现 0:0 假落点。
- [ ] Go/Rust 项目外结果读取前已由专用命令授权，打开为只读 tab；Java `jdt://` 结果使用原始 URI 与 class-file 内容通道。
- [ ] 多于 64 个不同目标 URI 的响应可见截断提示；2 MiB 超限为明确错误，不返回部分损坏 JSON。
- [ ] 未声明/实现 workspace-symbol resolve capability；通用 `lsp_request` 不增加 preauth。

## Dependencies

- 前置：`12-22-java-jdk-navigation` 提供命令、DTO、preauth 和 JDT URI 导航身份；它的 workspace-symbol API 是本子任务唯一传输入口。
- 不依赖 External Libraries Locate Current File 子任务。

## Out of Scope

- 无 range `WorkspaceSymbol` 的 `workspace/symbol/resolve` 支持。
- 空 query 全工作区符号枚举、全量/增量自建索引、外部文件文本搜索。
- 单文件 `textDocument/documentSymbol`、Find Usages 与 Implementations 既有模式替换。

## 完成总结（2026-12-22）

### 实现

- `symbolNavStore`：新增 `workspaceSymbols` 模式与 `openWorkspaceSymbols({ projectId, projectPath, languageId, navigate })`；`setQuery` 对非空 query 去抖（200ms）后调 `lspWorkspaceSymbols`，空 query 取消在途请求且不发 IPC；模块级代次（`workspaceSymbolSeq`）+ 当前 query 双重货币性，迟到响应不得覆盖新 query / 新模式；`truncated` 透传；`confirm` 对 workspaceSymbols 一律走注入的 editor 导航端口（项目内也不退回 `openProjectFile`）；`close` / 其他 open* 动作取消在途查询。
- `SymbolNavPalette`：新增占位 `Search symbols…`、空态 `No symbols found`、截断提示 `More results available — refine your query.`。
- 快捷键：`shortcutRegistry` 新增 `gotoSymbol`（默认 `Ctrl+T`，`editor` 类别，`allowInEditable`），并加入 IDEA 预设；`lspKeymapAssembly` 新增 `gotoSymbolKey` / `gotoSymbol` 绑定；`useLspNavigation` 注入 `runGotoSymbol`（当前项目 + 语言，目标走 `navigateToLocation`）。
- 结果项保留原始 `uri + range`，确认后统一由 `navigateToLspLocation` 处理项目内 / 外部只读 / JDT `virtualUri`。

### 测试

- 新增 `symbolNavWorkspaceSymbols.test.ts` 7 项（打开不请求 / 去抖 trim / 空 query 取消 / 迟到响应丢弃 / truncated / 确认走导航端口 / 切模式丢弃）。
- 新增 `SymbolNavPalette.workspaceSymbols.test.tsx` 2 项（占位/空态/截断提示、无截断不显示）。
- 扩展 `shortcutRegistry.hierarchy.test.ts`（Ctrl+T + 无冲突）、`lspKeymapAssembly.test.ts`（gotoSymbolKey 注册）。
- 相关 symbol-nav + editor hooks + shortcut 测试 87 项全绿。

### 未验（真机）

- Java / Go / Rust 真实 workspace-symbol 结果集与外部库覆盖（取决于各服务器索引）；本环境无运行中桌面 app。
- 高频类名（`String` / `List`）在真实大仓库下可能撞 2 MiB 原始预算而返回明确错误（fail closed，不截断）。

### 独立复核（trellis-check，2026-12-22）

结论：**无阻断项**。六条 AC 均有代码 + 测试证据；未误用通用 `lspRequest` 搜索、未新增 capability、`Ctrl+T` 无冲突且仅在编辑器 keymap 内生效。

已修复：

- **M1**：`runWorkspaceSymbolSearch` 缺查询上下文时收掉 `loading`，不留永久 spinner。
- **m1/m2**：keymap 用例补必填 `gotoSymbol`，并改为真实按键派发验证 handler 被调用。
- **m3**：新增「`gotoSymbol` 不进 `GLOBAL_ACTION_IDS`」回归钉。
- **m4**：「清空 query」用例改为 deferred 在途取消，真正验证迟到结果被丢弃。
- **m5**：workspaceSymbols 缺导航端口时 `showNavigationFailure` 后返回，不退回 `openProjectFile`。
- **m7**：修正 `location` / `languageId` / 前端上限常量注释。
- **m8**：`enforce_response_bytes` 文案补 workspace/symbol 的收窄建议。

遗留（可接受）：

- **m6**：失败与「无结果」均显示空态（仅 console.error）；后续可加 error 态/toast。
- **m9**：命令层 preauth 接线无直接单测（`distinct_uris` 纯函数已覆盖集合推导）；2 MiB 失败路径由共享 `enforce_response_bytes` 测试间接覆盖。
