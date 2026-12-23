# Design：外部库导航、符号搜索与当前文件定位

## 1. 任务拆分与依赖

父任务只持有跨子任务契约与集成验收，不直接实施业务代码。

| 子任务 | 职责 | 依赖 |
| --- | --- | --- |
| `12-22-java-jdk-navigation` | JDK 归档源码的有效 jdtls URI 绑定；通用 workspace symbol IPC/preauth 基础；虚拟文档 URI 生命周期修正 | 无 |
| `12-22-workspace-symbol-search` | 使用专用协议搜索命令构建编辑器内跨文件符号 palette | 依赖 JDK 子任务的 LSP URI/打开契约 |
| `12-22-locate-external-current-file` | 外部文件系统和归档叶子的 Locate Current File | 无；可并行 |

## 2. 跨子任务领域对象

### LSP workspace symbol

- LSP 输入是非空 `query`；输出只接受有可用 `uri + range` 的 `SymbolInformation` / `WorkspaceSymbol`。不声明 `workspace.symbol.resolveSupport`，也不伪造无 range 项的跳转位置。
- 新增专用 `lsp_workspace_symbols(projectPath, languageId, query)` 命令，调用 `workspace/symbol`，从实际响应取 URI 并写入现有 `(project, language)` preauth 表。通用 `lsp_request` 不增加记账副作用。
- 后端先对完整原始响应执行现有 2 MiB 检查，再按最多 64 个不同目标 URI 筛选可定位结果（与 `MAX_URIS_PER_SESSION` 容量一致），只记账并返回这批结果。返回 DTO 同时声明 `truncated`，前端提示用户缩小 query。这样 palette 可显示的外部目标都在授权表内，避免列表中后段 URI 被 FIFO 淘汰。
- 不预读搜索目标内容；点击时统一进入 `navigateToLspLocation`，由既有 `loadDefinitionTargetContent` / `resolveNavigationTargetContent` 处理项目内文件、外部只读文件和 `jdt://` 类文件。

### JDK JDT URI 身份

- `jdt:/...` 是 tab/FileRef 展示身份，不能当 LSP 文档 URI；`jdt://...?...` 是 jdtls 原始文档地址。两者不互相猜造。
- 对 External Libraries JDK 源文件，用源文件类名发起有界 `workspace/symbol` 查询；从响应中挑出 `jdt://` 项，并以 `fileRefFromLspUri` 与该 tab 的 `fileRefFromTabPath` 精确匹配。仅命中唯一有效 URI 时将它存入 `FileTabData.virtualUri`。零命中或多义时保留只读内容 tab，但不装配伪 LSP 文档。
- 该映射使用同一个 `lsp_workspace_symbols` 专用命令，因此被选中的 JDT URI 同时获得 preauth，后续 `java/classFileContents` 和跳转读取沿用既有命令安全边界。
- `FileViewer` 必须透传 `virtualUri`；编辑器 client 与 Cmd/Ctrl-link probe 共用同一个有效文档 URI resolver。rawless `jdt:/` tab 返回“无 LSP URI”，不触发 client acquire、claim ownership、link probe 或 `file://` 拼接。

### 外部归档 locator

- `FileOrigin` 继续只负责 label/kind/rootPath 展示与分类。
- 新增可选的归档定位值（命名由子任务确认），最少包含 `{ archivePath, entryPath }`，放在 `FileTabData`；`archivePath` 必须是外部树中可定位到的归档节点身份，`entryPath` 是相对归档根的条目路径。
- JDK 与 Maven 源码树使用同一归档 locator 语义。列举时源码 sibling 的内部选择不能让 locator 变成一个用户看不到的 `-sources.jar` 节点；列举/读取仍由后端 `effective_archive` 处理。必要时把“显示归档路径”与“实际读取归档路径”作为两个有名字段传递，不在前端从路径名猜 `-sources` 关系。

## 3. 数据流

```text
JDK archive leaf ── materialize/read ──> readonly tab (jdt:/ identity + virtualUri)
                                             │
                                             └─ valid URI only ──> Java LSP navigation

Editor Ctrl+T / Go to Symbol
  ──> workspace/symbol(query) dedicated command
  ──> response byte budget + bounded URI preauth
  ──> normalized SymbolNav items with URI/range
  ──> navigateToLspLocation
  ──> project editable / external readonly / JDT virtual tab

Locate Current File
  ──> LocateTarget { workspace | external-fs | external-archive }
  ──> workspace target: existing locateFile flow
  └─> external target: external tree locate/load/select/active/scroll flow
```

## 4. File tree定位模型

- `useLocateFileInTree` 返回带域的联合目标，而不是把所有路径压成一个字符串：`workspace(relativePath)`、`external-fs(filePath)`、`external-archive(archivePath, entryPath)` 或 `null`。
- Workspace classification 用当前 active checkout root 做边界解析；项目内定位继续 `relativeToRoot` + `useFilePanelState.locateFile`，工作区 loader 和 selected state 不改变。
- 外部 filesystem target 用现有 FileRef 边界函数找到匹配的已探测根/依赖条目，然后由外部树懒加载路径各级目录；不可将绝对路径交给 `expandPathParents`。
- Archive target 由显式 locator 找到可见归档节点，沿 `entryPath` 的目录段逐层加载，选择归档叶子。节点 id 生成与匹配集中在 externalLibraryTree 的单一纯函数中。
- `useExternalLibrariesTree` 暴露 `locate(target)` 并返回明确命中/未命中；`useFilesPanelExternalTree` 将其桥接到 `FilesPanel`。合并行仍由 `FileTreeList` 虚拟列表渲染和滚动。
- 外部行 active/selected 投影由外部树状态负责；在切回 workspace 时只给工作区盖章，避免两个树域用裸路径串扰。

## 5. SymbolNav 与输入体验

- 在现有 SymbolNav palette 增加 `workspaceSymbols` 模式，复用列表呈现、键盘选择、确认与关闭，不另建重复弹窗。
- 入口是编辑器 `Go to Symbol` 快捷键（默认 `Ctrl+T`，配置仍走 shortcut registry），用当前前台文件 tab 的项目/语言上下文；不依赖命令面板的全局上下文。
- query 经短 debounce（建议 150–250ms）后发送；trim 后空 query 不调用 IPC；请求序号或取消令牌确保旧响应不会覆盖新 query。
- 最多呈现 200 项；后端至多授权 64 个不同 URI，超出通过 `truncated` 给出缩小 query 提示。类型/容器/文件路径作为描述字段，保持同名符号可辨识。
- 不增加 LSP capability。若未来要支持无 range 的 `WorkspaceSymbol`，必须另做 resolve 消费实现并在同一 diff 内实现能力声明契约。

## 6. 兼容、安全与错误

- 外部搜索目标只因 `workspace/symbol` 实际返回而授权；任意前端 URI 仍不能直接取得读权限。
- 读取目标继续通过 preauth + canonicalize + 512 KiB 读取上限；Java 虚拟 URI 继续通过 `lsp_read_class_file_contents`。
- 文件仍只读；定位元数据不改变 FileRef 身份、tab opaque id、保存/dirty 语义。
- 原始 workspace-symbol JSON > 2 MiB 明确失败；不截断、不批量读取内容。
- 无法解析的结果跳过或标为不可定位；外部根快照缺失、目标不在树、目录加载失败时保持当前 workspace 树状态，反馈按现有文件/LSP通知模式处理。

## 7. 重要取舍

- 使用服务器的 workspace symbol 索引而不是 Neeko 扫外部文件：Java/Go/Rust 的索引边界归各自 LSP server，避免重复实现语言解析和依赖图。
- 复用 `navigateToLspLocation`：使定义跳转、符号搜索一致遵守 FileRef identity、导航历史、只读判定、preauth 内容读取与 NavigateGoal。
- JDK URI 采用权威响应精确匹配：query 只是查找手段，FileRef identity 才是匹配判据；未找到不构造假 URI。
- 外部树维持独立数据域：只暴露 locate 命令和结果，不将 external children 写进 workspace `useFileStore.dirs`。

## 8. 回滚边界

- 子任务 1 可独立撤回专用 workspace-symbol command、JDT URI resolver 和虚拟文档传递变更；已有 definition/references 命令保持独立。
- 子任务 2 可独立撤回快捷键、palette mode 与 workspace-symbol 消费 UI；保留子任务 1 安全命令不会改变旧导航。
- 子任务 3 可独立撤回 structured locate target 和 archive locator；工作区定位旧路径保留。
