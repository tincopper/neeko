# Design：LSP Workspace Symbol 搜索 UI

## 前置接口

本任务依赖 `12-22-java-jdk-navigation` 已交付：

```ts
lspWorkspaceSymbols(projectPath, languageId, query): Promise<{
  symbols: WorkspaceSymbolDto[];
  truncated: boolean;
}>
```

每个可定位 DTO 至少有 `{name, kind, containerName?, uri, range}`。后端已为最多 64 个 distinct URI 做 preauth。前端不调用通用 `lspRequest` 搜索、不自行写 preauth。

## UI / store

- 在 `SymbolNavMode` 加 `workspaceSymbols`，复用 `SymbolNavPalette` 的 input/list/keyboard flow。现有 `structure`、`findUsages`、`implementations` 分支保持原语义。
- 在 `symbolNavStore` 增加 `openWorkspaceSymbols({ projectId, projectPath, languageId })`：打开模式时置 loading、空 query；query trim 空时只清当前列表不发 IPC；有效 query 触发 API 并把 DTO 变成带 `location` 的 `SymbolNavItem`。
- 在 palette input 的 workspaceSymbols 模式用 150–250ms debounce；每次 query 更新推进 request sequence，响应提交前复核 mode、project/language 和 sequence。旧请求不必取消后端执行，但结果必须丢弃。
- 结果 label 为 `name`；description 拼 kind、containerName 和 URI 派生的来源路径。URI 展示路径只走现有 `fromFileUri`/`jdtDisplayPath`，不用于身份判断。
- 每次请求最多消费/呈现 200 项；后端 `truncated` 时显示可见 “More results available; refine query” 提示。没有 range 的条目由 DTO/parser 排除，不创建 `SymbolNavItem.location`。
- `confirm` 检测 workspace symbol item 的 `location` 后通过打开时注入的 editor navigation port 调 `navigateToLspLocation`；外部/jdt 目标不得退回 `openProjectFile`。

## 入口

- `shortcutRegistry.ts` 新增 `gotoSymbol`，显示 label “Go to Symbol”，默认 `Ctrl+T`，可编辑快捷键设置。
- 由 `useLspNavigation` 在 CodeMirror keymap 中绑定。handler 从当前 tab 稳定的 `projectPath` 取当前 `languageId`（ref 只在回调执行时读），调用 `openWorkspaceSymbols`；没有项目/语言 URI 时返回 false。
- 不接入全局 Command Palette：该 palette 的 `ActionContext` 没有当前 LSP language/editor navigation port，添加全局动作需要另一组跨层上下文改动，当前编辑器级入口已足够支持用户在代码中发起搜索。

## Navigation/data semantics

- workspace symbols 是服务器结果而非文件系统索引；不读取 Quick Open 文件索引，也不扫描外部 root。
- 所有结果进入现有 `navigateToLspLocation`：项目内编辑、外部只读、JDT `virtualUri`、导航历史和 NavigateGoal 保持单一实现。
- 搜索 palette 不批量读内容；目标只在用户确认后按当前 `navigateToLspLocation` 执行。
- 实际可见集合由 Java/JDTLS、gopls 或 rust-analyzer 的 workspace index 决定；前端不分语言改查询或结果。

## 错误与性能

- 请求失败关闭 loading 并显示可理解的错误/空结果反馈，不能留下永久 spinner。
- 结果序号与 project/language 都必须纳入提交货币性检查，切 tab/项目时陈旧回包不可覆盖。
- 空 query 不触发 IPC；仅有效输入触发 debounce；原始响应超 2 MiB 在后端明确失败；URI 数量截断由 DTO 字段显式反馈。

## Tests

- store：query 去抖/输入序列、空 query、不覆盖迟到响应、切 project/language 结果淘汰、truncated/错误状态。
- parser：SymbolInformation 与 WorkspaceSymbol 有 range 两种形态；无 range/非法 uri 排除；kind/container/path 展示。
- palette/keymap：workspaceSymbols 占位文案、选中/确认、快捷键绑定和现有模式未变。
- navigation：项目内 result 调 injected navigate；外部 fs 只读；JDT 保留 URI/virtualUri。
