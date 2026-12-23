# Files Locate Current File：External Libraries 断链调查

## 结论

当前 `Locate current file` 只接通了工作区文件树。外部 Go/Rust 文件与 JDK/Maven 归档叶子都能打开成只读 tab，但当前定位按钮和切 tab 自动定位会把它们送入工作区树的 `locateFile`，不会调用外部树的选择、展开或滚动通道。

断链有三处：

1. `useLocateFileInTree` 只返回一个字符串路径。工作区外的 Go/Rust 路径虽然被原样返回，但后续仍按工作区相对路径处理。
2. `FilesPanel` 对外部行只做 `rows` 追加；`activeFilePath`、`selectedPath`、`locateFile` 都来自工作区状态，外部树自己的 `selectedPath` 没有接入定位入口。
3. 归档叶子的 `archivePath/entryPath` 只存在 `ExternalNodeMeta` 侧车表。打开归档叶子时元数据被丢弃，tab 只保存 `origin`、`filePath` 和 JDK 的 `virtualUri`，之后无法可靠反查 Maven 源码 jar 或 JDK archive 叶子。

## 当前调用链与证据

### 1. Wrapper 把所有 file tab 都投影成工作区树路径

- [`useLocateFileInTree.ts:19`](../../../../src/features/file/hooks/useLocateFileInTree.ts:19) 从 `selectActiveTab` 读取当前 workspace 的前台 tab。
- [`useLocateFileInTree.ts:31-35`](../../../../src/features/file/hooks/useLocateFileInTree.ts:31) 对所有 `file` tab 都执行 `relativeToRoot(rootPath, activeTab.data.filePath)`，并只返回 `{ canLocateFile, filePath }`。
- [`FilesPanelWrapper.tsx:55`](../../../../src/app/dock/wrappers/FilesPanelWrapper.tsx:55) 以 `fileRootPath = worktreePath ?? project.path` 调用该 hook；[`FilesPanelWrapper.tsx:218-235`](../../../../src/app/dock/wrappers/FilesPanelWrapper.tsx:218) 同时把同一个字符串传给 `activeFilePath`、`locateTargetPath`。

对工作区文件，这个投影正确：`/repo/src/a.ts` → `src/a.ts`。对 `/usr/local/go/src/fmt/print.go`，`relativeToRoot('/repo', ...)` 会保守地返回原路径；对 `jdt:/java.base/.../String.java`，也会返回该虚拟身份。两者都仍被当成工作区树目标。

现有 hook 测试已经固定了这个行为：[`useLocateFileInTree.test.ts:83-87`](../../../../src/features/file/hooks/__tests__/useLocateFileInTree.test.ts:83) 断言 root 外绝对路径“原样返回”。这个断言本身没有错，但它只证明了转换函数，没有证明消费方会进入外部树。

### 2. FilesPanel 的定位入口始终是工作区 `locateFile`

- [`FilesPanel.tsx:120-145`](../../../../src/features/file/components/FilesPanel.tsx:120) 先用 `buildFileTreeView` 组装工作区节点；`activeFilePath` 和 `state.selectedNode` 只在这棵树上盖章。
- [`fileTree.ts:43-50`](../../../../src/shared/utils/fileTree.ts:43) 的 `buildFileTreeView` 只接收工作区 `dirs`。
- [`fileTree.ts:102-103`](../../../../src/shared/utils/fileTree.ts:102) 只按节点路径给工作区节点写 `is_active` / `is_selected`。
- [`FilesPanel.tsx:158-169`](../../../../src/features/file/components/FilesPanel.tsx:158) 再调用 `useFilesPanelExternalTree`，外部 rows 只在该 hook 内部被追加到工作区 rows 后面。
- [`FilesPanel.tsx:171-197`](../../../../src/features/file/components/FilesPanel.tsx:171) 的 `selectedPath`、定位按钮和自动定位 effect 全部使用 `state.selectedNode` / `locateFile(locateTargetPath)`；没有外部分支。
- [`useFilePanelState.ts:125-138`](../../../../src/features/file/hooks/useFilePanelState.ts:125) 的 `locateFile` 先写工作区 `selectedNode`，再调用 `expandPathParents(path)`。它不会识别 `extlib:root`、绝对外部路径或 archive 合成 id。

外部树本身有独立选择状态：

- [`useExternalTreeExpansion.ts:54-82`](../../../../src/features/file/hooks/useExternalTreeExpansion.ts:54) 持有 `selectedPath`，并按项目根/语言集合分槽。
- [`useExternalLibrariesTree.ts:105-109`](../../../../src/features/file/hooks/useExternalLibrariesTree.ts:105) 取得该选择状态；[`useExternalLibrariesTree.ts:209`](../../../../src/features/file/hooks/useExternalLibrariesTree.ts:209) 只给外部行写 `is_selected`。
- [`useFilesPanelExternalTree.ts:54-77`](../../../../src/features/file/hooks/useFilesPanelExternalTree.ts:54) 的外部点击才会调用 `external.select(path)`。

因此手动点击外部行可以选中，当前 tab 定位不能复用这条路径。外部 hook 也没有向 `FilesPanel` 暴露 `selectedPath`、`locate` 或 `activePath`。

### 3. 外部 filesystem 根的节点身份与 tab 身份目前可匹配，但没有接线

- [`externalLibraryTree.ts:7-12`](../../../../src/features/file/utils/externalLibraryTree.ts:7) 规定库根、目录、普通文件行使用目标环境内绝对路径；这与 Go/Rust 外部 tab 的 filesystem `filePath` 形态相容。
- [`externalLibraryTree.ts:116-185`](../../../../src/features/file/utils/externalLibraryTree.ts:116) 从快照生成库根、依赖目录和 `ExternalNodeMeta`。
- [`externalLibraryTree.ts:236-243`](../../../../src/features/file/utils/externalLibraryTree.ts:236) 让普通外部子节点继承父 `origin`。
- [`useExternalLibrariesTree.ts:153`](../../../../src/features/file/hooks/useExternalLibrariesTree.ts:153) 普通外部文件打开时调用 `openExternalReadOnlyFile({ projectId, filePath: path, origin })`。
- [`openFile.ts:90-135`](../../../../src/features/quick-open/openFile.ts:90) 通过 `sourceIdentityOf` 和 `findFileTabByPath` 去重，读取真实绝对路径，并在新 tab 中保存 `readOnly` 与 `origin`。

这条链已经具备 Go/Rust 的最小匹配信息：外部行是绝对路径，tab 的 `filePath` 也是 filesystem identity。定位时应使用 `FileRef` 的 `sameFile` / `sameFileAt` 进行匹配，不应新增裸字符串、前缀或 `endsWith` 比较。

当前缺口是它没有被作为外部目标传入外部树；绝对路径被误交给工作区的 `expandPathParents`。

### 4. JDK archive 叶子的节点身份和 tab 身份不相同

外部 archive 树的叶子是合成节点：

- [`externalLibraryTree.ts:56`](../../../../src/features/file/utils/externalLibraryTree.ts:56) 的 `ExternalNodeMeta.archive` 保存 `{ archivePath, entryPath }`。
- [`externalLibraryTree.ts:261-274`](../../../../src/features/file/utils/externalLibraryTree.ts:261) 生成 `extlib:archive:<archivePath>:<entryPath>` 节点 id，并把 archive 上下文写入 meta。
- [`externalLibraryTree.ts:171-187`](../../../../src/features/file/utils/__tests__/externalLibraryTree.test.ts:171) 已测试 JDK 叶子携带 `archivePath=/jdk/lib/src.zip` 与 `entryPath=java.base/java/lang/String.java`。
- [`useExternalTreeExpansion.ts:119-131`](../../../../src/features/file/hooks/useExternalTreeExpansion.ts:119) 展开时以 `entryPath` 作为 archive `subpath`，并以 `archivePath` 作为列举根。

打开时：

- [`useExternalLibrariesTree.ts:136-150`](../../../../src/features/file/hooks/useExternalLibrariesTree.ts:136) 用 `entry.archive.archivePath/entryPath` 调 `lspReadExternalArchiveEntry`，后端把源码落盘后返回真实路径，再传给 `openExternalReadOnlyFile`。
- [`openFile.ts:110-135`](../../../../src/features/quick-open/openFile.ts:110) 对 JDK 缓存路径执行 `sourceIdentityOf`；JDK cache path 会收敛成 `jdt:/java.base/java/lang/String.java`，tab 保存 `origin`，但不保存 archive entry。

所以当前 tab 既不是 archive 合成 id，也没有足够元数据生成该 id。`virtualUri` 只服务 jdtls 的 LSP 文档请求，不是文件树定位地址；[`FileTabData` 仅有 `origin` 与 `virtualUri`](../../../../src/shared/types/tab.ts:111)。

Maven 依赖的缺口更明确：源码 jar 叶子打开后返回的是源码缓存中的真实 filesystem path，但它的 `origin.rootPath` 仍是 Maven repository 根。仅凭 `origin` 和 cache path 不能可靠得出原始 `archivePath/entryPath`，不能在消费侧反解缓存布局。

现有外部树测试只验证“归档叶子能读出并打开”为只读 tab：[`useExternalLibrariesTree.test.ts:330-374`](../../../../src/features/file/hooks/__tests__/useExternalLibrariesTree.test.ts:330)。没有断言 archive locator 穿过 open → tab → locate。

### 5. `origin` 是展示元数据，不是 archive 定位元数据

- [`file.ts:118-126`](../../../../src/shared/types/file.ts:118) 定义 `FileOrigin` 为 `kind/label/rootPath`，注释明确它只用于页签徽标、头部 chip 和面包屑根段。
- [`externalRootsStore.ts:101-122`](../../../../src/features/lsp/store/externalRootsStore.ts:101) 的 `classify` 只按最长外部根前缀返回 `FileOrigin`；JDT 虚拟目标只回退到可用 Archive 根，不返回具体 entry。
- [`resolveNavigationTarget.ts:79-85`](../../../../src/features/editor/utils/resolveNavigationTarget.ts:79) 的 LSP 定义跳转也只把 `origin` 放进解析结果。
- [`navigateToLspLocation.ts:137-155`](../../../../src/features/editor/utils/navigateToLspLocation.ts:137) 创建外部 tab 时保存 `origin` 和 JDT `virtualUri`，没有 archive entry locator。

结论：不要把 `origin.rootPath` 改成“当前归档文件”来承载定位信息。它现在同时承担展示根和分类根语义，Maven 依赖尤其需要 repository 根。应添加独立的、可选的 archive locator 字段，或使用等价的独立外部树定位目标类型。

## 最小接线设计

### A. 把定位目标从字符串提升为带域的目标

保留当前工作区路径行为，增加一个文件树域内的目标联合类型。建议形状如下，字段名可按项目命名约定调整：

```ts
type FileTreeLocateTarget =
  | { kind: 'workspace'; path: string } // 相对 fileRootPath 的路径
  | { kind: 'external-fs'; path: string } // 目标环境绝对 filesystem path
  | {
      kind: 'external-archive';
      archivePath: string;
      entryPath: string;
    }
  | null;
```

`useLocateFileInTree` 仍只从 `selectActiveTab` 取当前 tab，新增的工作是：

- 项目内 filesystem tab → `workspace`，`path` 继续使用现有 `relativeToRoot`。
- 工作区外的 Go/Rust filesystem tab → `external-fs`，保留 tab 的真实 filesystem path；匹配消费方走 `FileRef`。
- JDK/Maven archive 叶子 tab → `external-archive`，从 tab 持有的 archive locator 读取，不从 `jdt:/` 或源码缓存路径猜测。
- 非 file tab → `null`。

`canLocateFile` 仍表示有当前 file tab，现有工作区按钮行为不变；若外部目标没有可用外部根，可由外部 locator 返回“未命中”，但不能再调用工作区 loader。

### B. 让 archive locator 穿过打开 tab

最小字段可以是 `FileTabData` 上的可选字段，例如：

```ts
externalArchive?: {
  archivePath: string;
  entryPath: string;
};
```

它与 `origin` 分工：

- `origin` 继续负责 `sdkStdlib/dependencyCache/archive`、label、展示根。
- `externalArchive` 只负责树定位和归档读取的稳定地址。

接线点：

1. [`useExternalLibrariesTree.ts:146-153`](../../../../src/features/file/hooks/useExternalLibrariesTree.ts:146) 调 `openExternalReadOnlyFile` 时把 `entry.archive` 一起传入；普通 filesystem 外部文件不需要该字段。
2. [`openFile.ts:90-135`](../../../../src/features/quick-open/openFile.ts:90) 在新 tab data 中保留该字段；已有 tab 复用时不需要重写，只需激活并更新导航目标。
3. JDK/Maven 归档叶子都走同一字段。不要针对 JDK 单独从 `jdt:/` 解析，避免 Maven 继续断链。
4. 由 LSP 直接打开的外部目标：Go/Rust 可用 filesystem path；JDK `jdt://` 若要支持定位到 archive 树，需要在创建 tab 时补同一个 locator。JDK 可由解析出的 module/class path 形成 entry；Maven/依赖源码若没有可靠的后端来源映射，应先保持“可打开但未必可定位”的降级，不能从 cache 布局消费侧反解。

如果不希望扩展 `FileTabData`，也可以把同样的 locator 放进一个名为 `externalTreeRef` 的可选 tab 字段；关键要求是它必须是显式数据，而不是 `origin` 或缓存路径的隐式反解析。

### C. 外部树提供统一 locate 读写入口

在 [`useExternalLibrariesTree.ts`](../../../../src/features/file/hooks/useExternalLibrariesTree.ts) 暴露一个 `locate(target)`，内部复用现有 `toggle` / `loadChildren` / `select`：

- `external-fs`：按 `FileRef` 判断目标是否在某个外部根下，展开 `External Libraries` → 库根 → 逐级父目录，加载缺失目录，然后选中绝对路径叶子。
- `external-archive`：以 `{ archivePath, entryPath }` 找到对应 archive root，按 entry path 的目录段逐层展开，最后选中统一生成的 archive node id。
- 所有匹配使用 `relativeToRootOrNull`、`sameFile` 等 `fileRef` 边界函数；archive entry 是归档内部路径，使用结构化 locator 与一个集中生成 node id 的 helper，不在消费侧拼多套字符串。
- 返回是否命中/加载失败，供按钮或通知处理；外部失败不能污染工作区展开态和选中态。

`useFilesPanelExternalTree` 应透传：

- `locate(target)`；
- 外部 `selectedPath`；
- 当前外部目标的 `activePath` 或在组装时直接给对应 node 盖 `is_active`。

`FilesPanel` 的最小分流：

```text
workspace target  -> state.locateFile(path)
external target  -> externalTree.locate(target)
```

自动定位 effect 和定位按钮共用该分流。`FileTreeList` 仍接收合并 rows；滚动使用最终命中的统一 `selectedPath`，这样外部行加载完成后仍由同一个 `idx` effect 滚动。

### D. 保留工作区路径的原有投影

不要让外部逻辑改写工作区 `activeFilePath`：

- workspace target 继续传相对路径给 `buildFileTreeView`，维持 `is_active` 和 `useDirExpansion` 现有行为。
- external target 给工作区 `activeFilePath=null`，由外部树组装 `is_active`。
- 工作区 `selectedNode` 与外部 `selectedPath` 可以继续分域；`FilesPanel` 在交给 `FileTreeList` 前选择当前目标域的 selected path，或把选择状态统一成显式的 `{scope, path}`，不要让两边用相同裸字符串互相覆盖。

## 测试边界建议

### 1. `useLocateFileInTree` / 目标投影单测

文件：[`src/features/file/hooks/__tests__/useLocateFileInTree.test.ts`](../../../../src/features/file/hooks/__tests__/useLocateFileInTree.test.ts)

保留现有工作区用例，并增加：

- `/repo/src/a.ts` → `{ kind: 'workspace', path: 'src/a.ts' }`，现有相对路径行为逐字不回归。
- `/usr/local/go/src/fmt/print.go` → `{ kind: 'external-fs', path: '/usr/local/go/src/fmt/print.go' }`，不再只是“原样字符串”。
- `jdt:/java.base/java/lang/String.java` + archive locator → `{ kind: 'external-archive', archivePath, entryPath }`。
- terminal / diff / 无 tab → `null`，定位按钮不可用。
- worktree tab 仍以当前 `fileRootPath` 为 workspace 基准；切主仓/worktree 不得把 workspace tab 误判成外部。

### 2. archive 元数据穿透测试

扩展 [`useExternalLibrariesTree.test.ts`](../../../../src/features/file/hooks/__tests__/useExternalLibrariesTree.test.ts) 与 [`openExternalFile.test.ts`](../../../../src/features/quick-open/__tests__/openExternalFile.test.ts)：

- JDK `src.zip` 叶子：断言 `lspReadExternalArchiveEntry(archivePath, entryPath)`，以及 `openExternalReadOnlyFile` 收到同一 locator。
- Maven `demo-1.0.jar` 源码叶子：断言 locator 指向 binary/source archive 和 entry，不把 Maven repository 根误当归档文件。
- 普通 Go/Rust 外部文件：不带 archive locator，仍保存 `readOnly + origin`。
- `openExternalReadOnlyFile` 复用已有 tab 时保持同一 tab id、只更新 `navigateGoal`，不生成第二个 external tab。

### 3. 外部 locate 纯模型/Hook 测试

在 `useExternalLibrariesTree` 或新增 locator 测试中固定：

- 外部根折叠时，Go/Rust 目标能逐级展开并选中叶子。
- 目标在已展开深层目录时不重复列举无关目录。
- JDK archive 目标按 `archivePath + entryPath` 命中合成叶子；不能用 `jdt:/...` 直接与 `extlib:archive:...` 字符串相等。
- Maven archive 目标与 JDK archive 目标都走同一 locator 分支。
- 不可用根、列举失败、目标不在快照内时返回未命中/错误，不调用工作区 `expandPathParents`，不改变工作区 `dirs`、展开态或选中态。
- 同名文件位于不同外部根时，按根/locator 匹配，不能按 basename 命中。

### 4. Wrapper 生产接线回归

扩展 [`FilesPanelWrapper.wiring.test.tsx`](../../../../src/app/dock/wrappers/__tests__/FilesPanelWrapper.wiring.test.tsx)：

- 现有 `src/deep/a.ts` 用例保持绿色：工作区 tab 仍由 workspace loader 展开祖先、产生 `data-active=true`，并滚动到行。
- Go/Rust 外部 tab：点击 `Locate current file` 或切 tab 自动定位时，外部库根/目录被展开，外部行出现 `data-active` / `aria-selected`；断言工作区 loader 未收到 `/usr/local/...` 之类的外部路径。
- JDK archive tab：定位到 `String.java` 叶子，断言实际加载的是 archive entry 的父链。
- Maven archive tab：定位使用显式 locator，不能因 tab `filePath` 是源码 cache path 而落入工作区树。
- workspace → external → workspace 切换时，旧外部选中态不冒泡到工作区，工作区当前 tab 仍正常高亮；反向切换同理。
- 关闭外部 file tab 后 `canLocateFile=false`，不执行任何 locate。
- `autoLocateFileOnTabSwitch=false` 时不自动定位，但手动按钮仍走相同外部分流。

## 不应纳入本次最小修复的内容

- 不改变 `FileRef`、`sourceIdentityOf`、`findFileTabByPath` 的身份规则；它们已经负责工作区、Go/Rust filesystem 和 JDK tab 去重。
- 不把外部库行并入 `useFileStore.dirs` 或工作区 watcher；[`useExternalLibrariesTree.ts` 的职责边界](../../../../src/features/file/hooks/useExternalLibrariesTree.ts:1) 已明确两者解耦。
- 不把 `origin` 改造成归档定位对象；现有编辑器 header、面包屑和 `externalRootsStore.classify` 都依赖它的展示/分类语义。
- 不用 `activeFilePath` 给合并后的所有 rows 做字符串匹配；工作区相对路径、外部绝对路径、JDT 虚拟身份和 archive 合成 id 属于不同寻址域。

## 相关规范

- 前端路径身份规则：[`src/AGENTS.md`](../../../../src/AGENTS.md) 红线 12，所有同文件判定必须经 `FileRef`。
- 状态单源规则：[`state-management.md`](../../../../.trellis/spec/frontend/state-management.md)，跨域消费应读取对方公开接口，不维护外部树/工作区树的影子状态。
- 归档 DTO：[`lspApiTypes.ts:66-104`](../../../../src/features/lsp/api/lspApiTypes.ts:66)。
- 外部根分类：[`externalRootsStore.ts:101-122`](../../../../src/features/lsp/store/externalRootsStore.ts:101)。
