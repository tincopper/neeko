# Implement：跨文件 LSP 符号搜索

## 顺序

1. 确认父任务子任务 1 已归档，读取其 workspace-symbol DTO/API/JDT URI contract 与最新 diff。
2. Red：补 workspace symbol parser/store 测试，覆盖 SymbolInformation/WorkspaceSymbol、无 range、空 query、迟到响应、截断、错误态。
3. Red：补快捷键装配与 palette 模式/确认导航测试；既有 structure/findUsages/implementations 测试应仍通过。
4. Green：在 `symbol-nav` store 加 `workspaceSymbols` 模式与 request sequence；增加 parser 但不将当前文件 `documentSymbols` 改成跨文件类型。
5. Green：在 `SymbolNavPalette` 增加模式占位/截断提示；store 调专用 `lspWorkspaceSymbols` API。
6. Green：在 `shortcutRegistry` 增加 `gotoSymbol`（Ctrl+T），`useLspNavigation`/keymap assembly 只注入当前编辑器项目、语言和统一导航回调。
7. 集成测试：项目内、Go/Rust 外部、JDT 结果分别走统一 navigate port；通用 `lsp_request` mock 不得出现 workspace/symbol 调用。
8. 单文件相关 Vitest 红绿观察；必要时手测 Go/Rust/Java workspace symbols 和实际外部库集合；记录未实机验证范围。
9. 同步 frontend LSP/navigation spec 与 shortcut 文档；收尾按根规范跑一次 `pnpm check:quick`，检查 IPC/能力声明/preauth 边界。

## 风险点

- 后端最多返回 64 distinct URI；palette 必须显示 `truncated`，不能让不可点击结果看起来像完整结果。
- 不 range 的 WorkspaceSymbol 不是精确跳转目标；不声明 resolve capability，不造 0:0。
- 真实服务器对外部库的索引范围存在差异，产品契约是“服务器可见集合”；测试必须区分协议客户端正确性与服务器实际索引覆盖。
