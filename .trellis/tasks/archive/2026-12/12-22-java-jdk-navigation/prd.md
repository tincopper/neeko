# 修复 Java JDK 外部源码的 LSP 导航身份

> 子任务：父任务 `12-22-editor-navigation-external-libraries`。本子任务交付 JDK 源码 URI 身份与 workspace-symbol 安全通道基础；跨任务契约见父 `design.md`。

## Goal

从 External Libraries 打开的 JDK 源文件具备真实且可继续使用的 jdtls LSP 文档 URI；当 jdtls 没提供可匹配的 URI 时，源码仍可只读查看，但不产生伪 `file://` 文档或伪请求。

## Requirements

- R1.1 从 JDK archive leaf 的显示 FileRef 推导类名查询，通过 jdtls `workspace/symbol` 响应解析候选原始 URI，并以 `FileRef` identity 精确匹配当前 JDK 源文件；仅唯一、有效的 `jdt://` URI 可以成为 `FileTabData.virtualUri`。
- R1.2 新增专用 `lsp_workspace_symbols` IPC/API：校验非空 query、确保语言 session、调用标准 `workspace/symbol`、记录响应 URI 为 preauth；不修改通用 `lsp_request` 的授权行为。
- R1.3 workspace-symbol 响应先执行 2 MiB 检查；最多授权/返回 64 个不同目标 URI 的可定位结果并带明确 `truncated` 信息，以匹配 preauth FIFO 容量。无 range 结果不伪造 `0:0`。
- R1.4 统一 Tab → FileTab 对 `virtualUri` 的传递。编辑器 LSP client 与 link probe 共用有效 URI resolver；只有 `jdt:/` display path 时不创建 LSP client、ownership claim、probe 或 `file://` URI。
- R1.5 已有 Java definition/navigation 行为、JDT `java/classFileContents` 门控、只读与 tab FileRef identity 保持不变。

## Acceptance Criteria

- [x] External Libraries 中打开 JDK `java.base/java/lang/String.java` 后，tab 保存可由 jdtls 返回且与其 JDT FileRef 匹配的原始 URI；从该页执行定义跳转能打开另一个 JDK 目标。
  （代码链路与单测已覆盖；**真机验证通过（2026-12-22，用户确认）**。）
- [x] URI 匹配零结果、多义结果、非法 URI 时源码只读可查看且 LSP 入口静默不可用；不存在伪 `file://<project>/jdt:/...` 请求。
- [x] 有效 jdt URI 经 `lsp_workspace_symbols` 响应授权后，`java/classFileContents` 可读取；不在当前项目/语言桶授权的 URI 仍被拒绝。
- [x] 专用命令对空白 query、超出 2 MiB 响应、超出 URI 上限的截断结果分别有可测、明确行为；通用 `lsp_request` 仍不记 preauth。
- [x] FileViewer 透传 `virtualUri`；普通外部 filesystem 文件与项目内普通文件的 `file://` URI 语义不变。

## Out of Scope

- Workspace Symbol palette UI、快捷键和用户搜索交互（子任务 `12-22-workspace-symbol-search`）。
- External Libraries 的 Locate Current File 展开与滚动（子任务 `12-22-locate-external-current-file`）。
- 通过猜测 jdt handle/query 或从物理缓存路径构造原始 JDT URI。

## 完成总结（2026-12-22）

### 后端

- 新增 `src-tauri/src/lsp/workspace_symbol.rs`：`extract_workspace_symbols`（只收有 `uri + range` 的 `SymbolInformation` / `WorkspaceSymbol`，无 range 跳过）、`normalize_query`（trim 后非空）、不同 URI 上限 `MAX_WORKSPACE_SYMBOL_URIS = 64`（= preauth 每会话容量）、符号数上限 `MAX_WORKSPACE_SYMBOLS = 200`、`truncated` 语义。
- `commands.rs::lsp_workspace_symbols`：薄命令（query 校验 → ensure session（无 didOpen）→ `workspace/symbol` → 原始响应 2 MiB 预算 → 提取 → 记账 preauth → 返回 `{symbols, truncated}` 再过一次预算）。
- `lib.rs` 注册命令；`lsp/mod.rs` 声明模块。
- 通用 `lsp_request` 未改动，仍不记账 preauth。

### 前端

- `lspApiTypes.ts` / `lspApi.ts`：`LspWorkspaceSymbolDto` / `LspWorkspaceSymbolResultDto` / `lspWorkspaceSymbols`。
- `lsp/api/jdtUriResolver.ts`：`resolveJdtUriForSource` —— `sourceIdentityOf` 归一 JDK 缓存路径 → jdt FileRef，用类名查询 `workspace/symbol`，以 `fileRefFromLspUri` + `sameFile` 精确匹配；零/多义/非 JDK/查询失败一律返回 `null`。
- `quick-open/openFile.ts`：`openExternalReadOnlyFile` 接受 `virtualUri`；新 tab 写入，已有 rawless tab 只补写 `virtualUri`（不递增 content revision）。
- `file/hooks/useExternalLibrariesTree.ts`：归档叶子读取后解析 JDK URI 并传入打开。
- `editor/components/FileViewer.tsx`：透传 `tab.data.virtualUri`。
- `editor/utils/lspDocumentUri.ts`：三态文档 URI 单点（虚拟 URI / rawless `jdt:/` → null / 普通路径 → `file://`）。
- `useLspClient.ts` / `useLspNavigation.ts`：共用该单点；rawless `jdt:/` 不再 acquire client / claim ownership / 建 link probe。

### 测试

- Rust：`lsp::workspace_symbol` 8 项（SymbolInformation / WorkspaceSymbol / 无 range / 同文件多符号 / URI 上限截断 / 符号数上限 / 非数组 / 空 query）；`cargo test --lib` 4101 通过。
- 前端：新增 `jdtUriResolver.test.ts` 5 项、`lspDocumentUri.test.ts` 4 项；扩展 `openExternalFile.test.ts`（virtualUri 写入与补写）、`FileViewer.tabs.test.tsx`（透传）、`useExternalLibrariesTree.test.ts`（JDK 叶子 URI 解析）；全量 `pnpm test:fe` 10008 通过。
- `pnpm check:quick` 30/30 护栏 + eslint/tsc/fmt/clippy 全绿。

### 真机验证（2026-12-22，用户确认）

- 从 External Libraries 打开 JDK 源码页后，jdtls `workspace/symbol` 返回的 `jdt://` URI 可与该页 JDT FileRef 精确匹配；从该页继续定义跳转可打开另一个 JDK 目标。
- 因此 `implement.md` 的风险门已解除，无需回到规划复核。

### 独立复核（trellis-check，2026-12-22）

结论：**无阻断项**。红线 4/8/14/15 未违规，未新增 capability，无 `languageId` 分支。

已修复：

- **M1/m4**：把「不同 URI 集合」收敛为 `ExtractedWorkspaceSymbols::distinct_uris()`，命令层不再另写一份去重；新增用例钉住「记账集合 = 结果不同 URI（去重、保序）」。
- **M2**：新增 `useLspClient.test.ts` —— rawless `jdt:/` 不 acquire / 不 claim / 不建 link probe；原始 `jdt://` 原样作为文档 uri。
- **m1**：`openExternalFile.test.ts` 补断言「补写 virtualUri 不递增 content revision」。
- **m2**：符号数上限检查移到 `parse_symbol` 成功之后，畸形溢出项不再误报 `truncated`。

遗留（非本次回归，已登记）：

- **m3**：`navigateToLspLocation` 命中已有 rawless tab 时不补写 `virtualUri`（本任务之前既有；父任务可后续收口）。
- **m5**：同一 JDK 类反复打开会重复查询 `workspace/symbol`（无缓存；可接受，后续 palette 子任务可评估按 FileRef 缓存）。
- **O1**：64 不同 URI 上限是 PRD 授权的取舍（预算进入可观测集合，但 `truncated` 显式暴露）；替代方案会引入「点了打不开」。
- **O2**：高频类名（`String` / `List`）可能撞 2 MiB 原始预算而降级为只读页；当前真机验证通过，后续 palette 子任务可评估插件级上限字段。

### 未验

- WSL/SSH 项目的 JDK 源码页（归档物化与 URI 解析均只在 Local 支持）。
