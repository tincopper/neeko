# 研究入口：外部库符号搜索与导航

## 核心判断

- 当前文件结构继续走 `textDocument/documentSymbol`。
- Java 类名、Go struct、Rust trait 的跨文件/外部库名称搜索统一走 `workspace/symbol`；现仓库只有方法名提示，没有实际实现。
- 外部搜索结果要能打开项目外文件，必须沿用现有 preauth + 只读导航链，因此建议增加语义明确的 `lsp_workspace_symbols` 专用后端命令；不要让通用 `lsp_request` 自动产生 preauth。
- 结果解析要处理 `SymbolInformation` / `WorkspaceSymbol`，优先要求带 `range` 的结果；当前没有 `workspace/symbol/resolve` 消费实现。
- 响应继续受 2 MiB IPC 上限、preauth 每 session 64 URI、单文件 preauth 读取 512 KiB 约束；搜索应使用非空 query、debounce/迟到结果淘汰、最多展示 200 项，不批量预读目标内容。
- 快捷键和命令面板都没有 Workspace Symbol 入口；File Structure/Find References 等现有 LSP 动作是 CodeMirror 编辑器级 keymap，Command Palette 是独立静态 action registry。

## 详细报告

1. [`symbol-protocol-and-current-surface.md`](./symbol-protocol-and-current-surface.md)：SymbolNav、LSP 协议形态、Java/Go/Rust 复用判断、现有 UI 缺口。
2. [`external-library-preauth-and-readonly-navigation.md`](./external-library-preauth-and-readonly-navigation.md)：普通外部 URI、`jdt://`、preauth 记录规则、是否需要专用后端命令。
3. [`command-shortcut-and-performance-constraints.md`](./command-shortcut-and-performance-constraints.md)：Tauri 注册、快捷键/命令面板接线、IPC 响应大小、超时、缓存与查询调度约束。

## 外部协议来源

- [LSP 3.17 `textDocument/documentSymbol`](https://microsoft.github.io/language-server-protocol/specifications/lsp/3.17/specification/#textDocument_documentSymbol)
- [LSP 3.17 `workspace/symbol`](https://microsoft.github.io/language-server-protocol/specifications/lsp/3.17/specification/#workspace_symbol)
