# Java JDK 外部源码跳转调查

> 任务：`12-22-editor-navigation-external-libraries`  
> 范围：只读检查 External Libraries 归档叶子、Java 源码物化、外部只读 tab、`FileTabData.virtualUri`、编辑器 LSP hooks 与 jdtls 请求链。  
> 结论基于当前源码与已有任务研究记录；本报告没有修改代码。

## 结论摘要

当前存在两条 Java 外部源码路径：

1. **jdtls definition / references 目标路径基本打通**：jdtls 返回带 handle query 的 `jdt://` URI；后端记录 preauth，JDT 内容走 `java/classFileContents`；前端以 `jdt:/...java` 作为 tab 身份，同时保留原始 URI（`virtualUri` 或 `content.path`），因此 `useLspNavigation` 可以继续发给 jdtls。
2. **External Libraries 的 JDK `src.zip` 叶子只能打开源码，不能继续做 LSP 导航**：归档叶子先被物化为 `~/.neeko/java-src-cache/...java`，`openExternalReadOnlyFile` 只保存 JDK display identity，没有原始 jdtls URI；随后 `useLspNavigation` 正确拒绝 `jdt:/...` 伪文档，但 `useLspClient` 仍会把该 display identity 拼成伪 `file://` URI。

因此，最小可行方向应分两层：

- **先修正确性**：外部 JDT display tab 没有原始 URI 时，client 和 link-highlight 不得创建伪 `file://` 文档；`FileViewer` 应完整透传 `virtualUri`。这能消除错误会话 / 伪 didOpen，但不会凭空赋予归档叶子 LSP 语义。
- **若产品要求“从归档叶子继续跳转/符号搜索”**：不能从 `jdt:/...`、缓存路径或 archive entry 自行拼出 `jdt://`。jdtls URI 的 query 是 JDT handle，必须由 jdtls 或后端的权威映射接口提供。需要增加“archive entry → 有效 jdtls URI”协议，或明确把归档叶子保持为只读源码查看页；不要伪造 URI。

## 1. External Libraries 归档叶子打开链

### 前端

- [`useExternalLibrariesTree.openFile`](../../../../src/features/file/hooks/useExternalLibrariesTree.ts#L128) 通过 `meta.get(path)` 取叶子元数据。
- 归档叶子携带 `entry.archive = { archivePath, entryPath }` 时，调用 `lspReadExternalArchiveEntry(projectPath, languageId, archivePath, entryPath)`，然后把返回的 `result.path` 传给 `openExternalReadOnlyFile`。
- 普通 Go/Rust 文件直接把外部绝对路径传给 `openExternalReadOnlyFile`。
- `origin` 只作为展示和来源分类传递；当前归档 locator 在 `ExternalNodeMeta` 侧车表中，打开后不会进入 tab。

归档节点身份与物理文件身份不同：

- [`buildExternalChildren`](../../../../src/features/file/utils/externalLibraryTree.ts#L257) 为归档节点生成 `extlib:archive:<archivePath>:<entryPath>`。
- `archivePath/entryPath` 只存在 `ExternalNodeMeta.archive`，不在 `FileTabData` 中。
- 这不会阻碍“点击叶子打开”，但会阻碍之后的“Locate current file”反查归档树；已有调查 [`files-locate-external-libraries.md`](./files-locate-external-libraries.md) 已详细记录该断点。

### Rust

- [`lsp_read_external_archive_entry`](../../../../src-tauri/src/lsp/commands.rs#L386) 只负责绑定目标环境并调度 manager。
- [`LspManager::read_external_archive_entry`](../../../../src-tauri/src/lsp/manager.rs#L666) 校验 archive root、取得插件声明的 materializer/cache subdir，再进入 `external_archive::read_entry`。
- [`external_archive::read_entry`](../../../../src-tauri/src/lsp/external_archive.rs#L238) 在 Local 上通过 `spawn_blocking` 物化归档成员，然后以 Trusted absolute path 读取文本，返回真实 `path + content`。
- `effective_archive` 会优先使用同目录的 `-sources.jar`，所以二进制 Maven jar 下载源码后，归档浏览能读到源码 sibling。

### Java 物化布局

- [`materialize_archive_entry`](../../../../src-tauri/src/lsp/java_source_materializer.rs#L187) 将 JDK 条目
  `java.base/java/lang/String.java` 落到：
  `~/.neeko/java-src-cache/jdk-src-<version>/java.base/java/lang/String.java`。
- 同一函数把 Maven 源码 jar 条目落到：
  `~/.neeko/java-src-cache/<main-jar-stem>/...`。
- [`LspJavaSourcePath::adapter_source_path`](../../../../src-tauri/src/lsp/java_source_materializer.rs#L109) 与归档 materializer 共用这套布局；已有测试 `archive_browsing_materializes_into_the_same_layout_as_navigation` 锁定了这一点。

这部分没有发现物化路径本身导致的 JDK 叶子打不开问题。断点发生在“物理路径如何变成编辑器 LSP 文档 URI”。

## 2. `openExternalReadOnlyFile` 与 tab 表示

[`openExternalReadOnlyFile`](../../../../src/features/quick-open/openFile.ts#L90) 做了三件事：

1. 用 `sourceIdentityOf(root, rawPath)` 生成 tab 身份；
2. 用 `canonicalFsPath(root, rawPath)` 保留真实绝对读取地址；
3. 新 tab 写入 `readOnly: true`、`origin` 和真实 `FileContent`。

对 JDK cache path，[`sourceIdentityOf`](../../../../src/shared/utils/fileRef.ts#L334) 经 `jdtIdentityOfJdkCachePath`（同文件 `#L355`）转换为 `jdt:/<module>/<pkg>/<Name>.java`。因此 JDK 归档叶子最终形态类似：

```text
FileTabData.filePath      = jdt:/java.base/java/lang/String.java
FileTabData.content.path  = /home/u/.neeko/java-src-cache/jdk-src-21/java.base/java/lang/String.java
FileTabData.readOnly      = true
FileTabData.origin        = { kind: 'archive', ... }
FileTabData.virtualUri    = undefined
```

当前 `openExternalReadOnlyFile` 的参数没有 `virtualUri` 字段；它也没有 archive locator 字段。已有 [`openExternalFile.test.ts`](../../../../src/features/quick-open/__tests__/openExternalFile.test.ts#L101) 只断言 JDK cache path 归一为 `jdt:/...`，没有断言 LSP 文档 URI或归档 locator。

### `FileViewer` 的附加丢失

[`tabToFileTab`](../../../../src/features/editor/components/FileViewer.tsx#L20) 从统一 `Tab` 投影到编辑器 `FileTab` 时传递了 `readOnly`、`origin` 和内容字段，但没有传递 `tab.data.virtualUri`。

定义跳转创建的 JDT tab 当前依赖 `content.path` 作为兼容兜底，所以很多路径仍能工作：

- [`navigateToLspLocation`](../../../../src/features/editor/utils/navigateToLspLocation.ts#L137) 创建 JDT tab 时写入 `virtualUri: location.uri`，同时 `loadDefinitionTargetContent` 返回的 content path 也是 jdt URI。
- [`tabLspDocumentUri`](../../../../src/shared/utils/jdt.ts#L37) 会从 `content.path` 兜底取原始 jdt URI。

但这只是偶然兼容，不是字段契约的完整传递。只要某个创建路径把 `virtualUri` 与物理 `content.path` 组合，`FileViewer` 就会丢失原始 URI。`FileTabData.virtualUri` 应被视为正式字段而非依赖 content path 的隐式副本。

## 3. `useLspClient` / `useLspNavigation` 的当前行为

### `useFileEditorLsp` 的输入

[`useFileEditorLsp`](../../../../src/features/editor/hooks/useFileEditorLsp.ts#L48) 传给 `useLspClient`：

```ts
virtualUri: tab.virtualUri ?? tabLspDocumentUri(tab)
```

对 definition 打开的 JDT tab，这通常得到原始 `jdt://...?...`。对 External Libraries 的 JDK cache 叶子：

- `tab.virtualUri` 没有值；
- `tabLspDocumentUri(tab)` 看到 `filePath = jdt:/...` 和 `content.path = /...java`，返回 `undefined`。

### `useLspNavigation` 的行为是安全的

[`resolveLspDocumentUri`](../../../../src/features/editor/hooks/useLspNavigation.ts#L31) 的守卫明确规定：

- 有 `tab.virtualUri` 时，原样返回；
- 能从 `content.path` 找到原始 jdt URI 时返回它；
- `filePath` 只是 `jdt:/...` display identity 时返回 `null`，不构造 `file://jdt:/...`。

因此 JDK archive 叶子打开后：

- `runGotoDef`、`runFindRefs`、`runFileStructure` 因 `lspDocumentUri === null` 直接返回 `false`；
- 不会把 `jdt:/...` 作为 jdtls 请求 URI；
- 当前文件 `documentSymbol`、定义跳转、引用查询均不可用。

这条 `useLspNavigation` 逻辑本身是正确的防御，不能为了“让按钮有反应”改成伪造 file URI。

### `useLspClient` 存在伪 URI 分支

[`useLspClient`](../../../../src/features/editor/hooks/useLspClient.ts#L31) 计算 `fileUri` 时：

```ts
virtualUri ? virtualUri : projectPath ? toFileUri(projectPath, filePath) : ''
```

当 `filePath = jdt:/java.base/...` 且没有 `virtualUri` 时，`toFileUri` 会把 display identity 当作相对路径，结果类似：

```text
file:///repo/jdt:/java.base/java/lang/String.java
```

这与 [`toFileUri`](../../../../src/features/lsp/api/languageMap.ts#L206) 的契约冲突：该函数只适用于物理文件路径；文档已明确虚拟 jdt 文档不走这里。

后果是：虽然 `useLspNavigation` 后续跳转键位被 null 守卫挡住，`useLspClient` 仍可能：

- 用伪 URI 调 `acquireLspPlugin`；
- `claimDocumentOwnership` 伪 URI；
- 通过 `useLspLinkHighlightExtension`（`useFileEditorLsp.ts#L92` 仍直接传 `toFileUri`）为伪 URI 配置 hover probe。

这会制造无意义的 didOpen/请求失败日志，且可能让 Java session 收到项目内不存在的伪文档地址。

## 4. jdtls definition / references 请求链路

### 已经打通的定义跳转

1. `useLspNavigation.runGotoDef` 使用 `resolveLspDocumentUri` 得到当前文档 URI，调用 `useLspDefinition.goToDefinitionWithContent`。
2. [`lspGoToDefinition`](../../../../src/features/lsp/api/lspApi.ts#L148) 调 `lsp_go_to_definition`。
3. [`lsp_go_to_definition`](../../../../src-tauri/src/lsp/commands.rs#L667) 确保 session、调用 `ensure_document_open`，发送 `textDocument/definition`。
4. 后端把响应中的所有目标 URI 写入 `record_navigation_targets`，再预读首个普通 file URI；JDT URI 不当路径预读。
5. 前端 [`loadDefinitionTargetContent`](../../../../src/features/lsp/api/definitionTarget.ts#L77) 对 `jdt://` 走 `readClassFileContents`，即 `java/classFileContents`。
6. [`lsp_read_class_file_contents`](../../../../src-tauri/src/lsp/commands.rs#L998) 要求 URI 是 jdt scheme 且已 preauth，然后转发 jdtls 非标准请求。
7. [`navigateToLspLocation`](../../../../src/features/editor/utils/navigateToLspLocation.ts#L36) 以 `jdtDisplayPath` 生成 tab 展示身份，并在 `#L155` 写入 `virtualUri: location.uri`。

这条链说明：**jdtls 原始 URI 是可继续导航的必要凭据**。缓存路径、display path、origin 都不能替代它。

### `document_open` 对 JDT 的处理

[`needs_backend_open`](../../../../src-tauri/src/lsp/document_open.rs#L30) 对 `jdt://` 返回 false；JDT 类文件是 jdtls 模型内的 IClassFile，不应被当作磁盘文件 didOpen。这与当前 definition tab 的 URI 形态一致。

### references

`lsp_find_references`（[`commands.rs#L791`](../../../../src-tauri/src/lsp/commands.rs#L791)）也记录所有返回 URI 到 preauth，因此 Find Usages 的 JDT 结果可以复用上述打开链。Java 插件显式关闭 `java.references.includeDecompiledSources`，避免 jdtls 反编译 AST 路径导致 references 失败；这是已有正确配置，不是本问题的断点。

## 5. 当前文件符号与全局符号搜索

### 当前文件符号

`useLspNavigation.runFileStructure` 通过 `useSymbolNavStore.openStructure` 请求 `textDocument/documentSymbol`。对“由 definition 打开的 JDT tab”，`virtualUri` / `content.path` 能提供有效 `jdt://` URI，因此这个路径理论上可用，且 `lsp_request` 会调用 `ensure_document_open`；`document_open` 会跳过 JDT didOpen。

对 External Libraries JDK archive 叶子，`resolveLspDocumentUri` 返回 null，所以当前文件符号搜索也被门控跳过。根因仍是缺少有效的原始 JDT URI。

### workspace symbol

当前仓库没有实际的 `workspace/symbol` 搜索入口：只有方法标签映射，没有前端 wrapper、专用后端命令或结果 UI。已有 [`symbol-protocol-and-current-surface.md`](./symbol-protocol-and-current-surface.md) 已记录这一缺口。

如果后续实现 Java/Go/Rust 的跨文件符号搜索：

- 不能只调用通用 `lsp_request('workspace/symbol')`，因为通用命令不记录 preauth；外部 `file://` / `jdt://` 结果点击时会被拒绝。
- 应增加明确的 workspace-symbol 命令，复用 `navigation_target_uris` / `record_navigation_targets`，再经过 2 MiB 原始响应预算。
- JDT 结果仍须保留原始 `jdt://` URI，点击统一进入 `navigateToLspLocation`。

## 6. 最小可行修复方向

### P0：修复伪 LSP 文档（低风险、应先做）

1. 让 `FileViewer.tabToFileTab` 透传 `tab.data.virtualUri`。
2. 让 `useLspClient` 在“只有 `jdt:/...` display identity、没有原始 `jdt://`”时返回空 URI，不调用 `toFileUri`。
3. 让 link-highlight 使用同一份有效文档 URI，不再无条件对 `filePath` 调 `toFileUri`。
4. 保留 `resolveLspDocumentUri` 对 rawless JDT display tab 返回 null 的行为；它是防止伪造协议地址的正确边界。

这组修复会让 JDK archive 叶子成为诚实的只读源码查看页，并消除伪 session / 伪 didOpen。它不会声称该页已具备 jdtls 语义导航。

### P1：使归档叶子可“定位到 External Libraries”

独立增加一个可选 archive locator 字段，例如：

```ts
externalArchive?: { archivePath: string; entryPath: string }
```

打开叶子时从 `ExternalNodeMeta.archive` 传入 `openExternalReadOnlyFile`，写入 `FileTabData`；FilesPanel 的 Locate current file 再按该 locator 展开 archive root 和 entry parent chain。不要从 `jdt:/` 或缓存路径反解 Maven archive；`origin` 继续只承担展示/分类职责。

这解决“当前文件定位”，但不自动解决叶子内 LSP 导航。

### P2：若必须支持归档叶子内继续 LSP 跳转

需要一个权威 URI 方案：

- 后端从 jdtls 模型取得 archive entry 对应的有效 `jdt://contents/...?...handle...` URI；或
- 增加一个 jdtls 适配命令，把 `{archivePath, entryPath}` 解析成 jdtls URI；或
- 明确产品语义：归档树叶子只负责源码浏览，继续跳转必须从 jdtls definition 打开的虚拟类文件页开始。

不能采用以下做法：

- `jdt:/...` 直接当 LSP URI；
- 从 `jdt:/...` 拼 `jdt://contents/...` 并省略 query；
- 从 `src.zip` entry 直接猜 query；
- 把物化 cache path 当 jdtls 文档地址。

`fileRef.lspUriOf`（[`fileRef.ts#L393`](../../../../src/shared/utils/fileRef.ts#L393)）已经表达了这一限制：JDT URI 没有 `jdtQuery` 就返回 null。

## 7. 建议补的测试

### 前端 tab 与 URI 传递

- `src/features/quick-open/__tests__/openExternalFile.test.ts`
  - 普通 Go/Rust 外部文件保持 `readOnly + origin`，不产生 `virtualUri`。
  - JDK cache path 仍归一为 `jdt:/...`，并验证若调用方提供 `virtualUri`，新 tab 保留原始 `jdt://...?...`。
  - archive locator（若采用 P1）原样进入 tab，不被 `sourceIdentityOf` 或 `origin` 吞掉。
- `src/features/editor/components/__tests__/FileViewer...` 或对应组合测试
  - 统一 `Tab.data.virtualUri` 到 `FileTab` 的投影不丢字段。
  - `content.path` 是物理 cache path、`virtualUri` 是 jdt URI 时，编辑器仍收到 `virtualUri`。

### `useLspClient` / `useLspNavigation`

- `useLspNavigation.test.ts`
  - raw `jdt://` tab 返回原 URI；
  - 只有 `jdt:/...` + 物理 cache `content.path` 时继续返回 null；
  - 普通外部绝对文件仍生成 `file://` URI。
- 新增或扩展 `useLspClient` 测试：
  - rawless `jdt:/...` 不调用 `toFileUri` / 不创建有效 client extension / 不 claim 伪文档；
  - raw `jdt://...?...` 原样作为 `fileUri`；
  - link-highlight 与主 client 共用有效 URI门控。

### External Libraries 归档链

- `useExternalLibrariesTree.test.ts`
  - JDK archive leaf 继续断言 `lspReadExternalArchiveEntry(archivePath, entryPath)`；
  - 若采用 P1，断言 `openExternalReadOnlyFile` 收到同一 archive locator；
  - Maven binary jar 下载 sources 后，读取源条目仍使用 effective sibling source jar，locator 不把 Maven repository 根误当 archive 文件。
- `java_source_materializer.rs` 现有布局测试旁增加边界测试：
  - JDK entry 与 DAP `cached_source_path` 得到同一物理 cache layout；
  - 记录“物理 cache path 不等于有效 jdtls URI”，防止未来测试把两者混为一谈。

### jdtls 请求链

- `commands.rs` 保持/补齐已有契约测试：
  - `lsp_go_to_definition`、`lsp_find_references` 的目标 URI 都进入 preauth；
  - `lsp_read_class_file_contents` 只接受已 preauth 的完整 `jdt://` URI；
  - archive 叶子读取命令不应隐式生成或伪造 jdt URI。
- `document_open.rs` 保持 `needs_backend_open(jdt://..., ...) == false`，并增加一条说明/测试覆盖“rawless `jdt:/` display path 不应被作为 LSP URI发送”（该判定最好在前端 URI resolver 测，而不是让 Rust 接收伪 URI）。
- 若实现 workspace symbol：补专用 command/API 的 preauth、2 MiB budget、`jdt://` target click-through 测试；不要修改通用 `lsp_request` 的全局副作用。

## 8. 不应改变的既有契约

- 不改变 `sourceIdentityOf`：JDK cache path → `jdt:/...` 是 tab/断点身份统一所需。
- 不把 JDT display identity 变成 `file://`：`jdt:/` 是展示/身份，不是服务器 URI。
- 不删 `classFileContentsSupport` 或 `java.references.includeDecompiledSources=false`：这是 jdtls definition/references 链的既有能力与稳定性配置。
- 不让 `lsp_request` 自动为任意方法结果写 preauth；workspace symbol 若要支持外部点击，应使用显式命令。
- 不把 archive locator 塞进 `FileOrigin`；`origin.rootPath` 当前是外部根分类和 UI 展示根。
