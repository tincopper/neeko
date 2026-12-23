# 支持 External Libraries 当前文件定位

> 子任务：父任务 `12-22-editor-navigation-external-libraries`。本子任务修改 FilesPanel 与 External Libraries 树接线，不改变 FileRef/Tab 身份模型。

## Goal

`Files: Locate Current File` 按钮和 tab 切换自动定位都能找到当前打开的外部库文件，并展开、选中和滚动到正确的 External Libraries 行。

## Requirements

- R3.1 定位输入为结构化联合目标：工作区相对文件、外部 filesystem 文件绝对地址、外部 archive `{ archivePath, entryPath }` 或无目标；不能把不同寻址域压成一个路径字符串。
- R3.2 工作区目标继续复用当前 `locateFile`、目录懒加载、选中、高亮和滚动路径，按当前 main/worktree root 判定。
- R3.3 Go/Rust 等外部文件系统目标匹配 External Libraries 注册根/依赖条目并逐级懒加载；绝对外部路径不得进入 workspace `expandPathParents` / `makeDirLoader`。
- R3.4 JDK `src.zip` 与 Maven `sources.jar` 叶子打开时把显式 archive locator 保存在只读 tab，Locate Current File 按此 locator 展开归档和父目录；不能从 `jdt:/` display identity、cache path、basename 或 `FileOrigin` 猜测归档来源。
- R3.5 `FileOrigin` 仍只承载展示来源；归档读取 path 可能与树中可见 binary jar 不同，locator 必须锚定可见 External Libraries 节点，后端仍负责 `effective_archive`。
- R3.6 两种树域各自拥有选中/active 投影；切 workspace/external tab 时只更新目标域。定位失败、根未探测或子目录加载失败不修改工作区展开态/选中态。
- R3.7 手动定位按钮不受 `autoLocateFileOnTabSwitch=false` 影响；关闭 file tab 后禁用定位。

## Acceptance Criteria

- [x] 打开 Go/Rust 外部库中的文件后，点击 Locate Current File 展开 External Libraries 对应根和父目录、选中并滚动到该文件；workspace dir loader 没收到外部绝对路径。（自动化测试覆盖；真机待确认）
- [x] tab 切换自动定位与按钮定位使用同一分流；设置关闭时不自动定位但手动定位可用。
- [x] 打开 JDK `src.zip` / Maven sources jar 内的源码叶子后，tab 保存显式 archive locator，手动和自动定位展开至正确叶子。（自动化测试覆盖；真机待确认）
- [x] Maven source sibling 的内部物理读取归档与 UI 可见 binary jar 关联正确；不能把不可见 `-sources.jar` 误作独立树节点。
- [x] 同名文件位于不同 library root/archive 时只定位由 tab locator 指向的那个。
- [x] 外部未命中/加载失败不修改 workspace dirs/selection/expanded state；workspace、worktree 定位既有测试保持通过。
- [x] `FileOrigin` 语义未扩展，文件身份仍通过既有 FileRef API。

## Out of Scope

- 改变 External Libraries 的根探测、列表筛选、文件 watcher 或 Quick Open 索引。
- JDK/Maven 外部文件的可编辑能力。
- 从 `FileOrigin.rootPath` 或 cache path 推导归档条目。

## 完成总结（2026-12-22）

### 实现

- **结构化定位目标**（`features/file/types.ts`）：`FileTreeLocateTarget = workspace | external-fs | external-archive | null`。
- **归档 locator**（`shared/types/file.ts` + `tab.ts`）：`ExternalArchiveLocator { archivePath, entryPath }`，写入 `FileTabData.externalArchive`；`openExternalReadOnlyFile` 新 tab 写入、已有 tab 补写；`FileViewer` 透传。`FileOrigin` 语义未变。
- **纯规划**（`externalLibraryTree.ts::planExternalLocate`）：
  - `external-fs`：最长包含根/条目 → 相对路径逐级前缀 = 祖先链；
  - `external-archive`：先定位可见归档节点的祖先链，再按 `entryPath` 段生成 `extlib:archive:<archivePath>:<prefix>`。
- **外部树**（`useExternalTreeExpansion`）：新增幂等 `ensureExpanded`；`loadChildren` 同步更新 ref（locate 连续展开不依赖 React 渲染时序）。
- **定位入口**（`useExternalLibrariesTree.locate`）：按计划逐级 `ensureExpanded` 后 `select(leafId)`，返回是否命中。
- **工作区/外部分派**（`useLocateFileInTree` + `useFilesPanelLocate` + `FilesPanel`）：
  - `useLocateFileInTree` 返回结构化目标（相对路径先 `canonicalFsPath` 锚定再判包含，避免相对 tab 被误判外部）；
  - `FilesPanel` 手动按钮与自动定位共用 `useFilesPanelLocate` 分派；外部目标不进入工作区 `expandPathParents`；
  - 选中路径按目标域取（外部用外部树 `selectedPath`，否则用工作区 `selectedNode`）。

### 测试

- 新增 `planExternalLocate` 纯函数 4 项（fs 祖先链 / 未命中 / JDK 归档逐级前缀 / 归档未加载）。
- 新增 `useExternalLibrariesTree.locate` 3 项（fs 展开选中 / 未命中不改选中 / 归档展开选中）。
- 重写 `useLocateFileInTree.test.ts` 9 项（workspace / external-fs / external-archive / jdt 无 locator / 相对路径 + root）。
- 扩展 `useExternalLibrariesTree.test.ts` 归档叶子断言 `externalArchive`。
- `FilesPanel` 相关测试改用 `locateTarget`；`FilesPanel.tsx` 保持 300 行 ratchet（定位分派抽 `useFilesPanelLocate`）。
- 全量 `pnpm test:fe` 10033 通过；`pnpm check:quick` 32/32 全绿。

### 未验（真机）

- 真实 External Libraries 树中 Go/Rust 文件与 JDK/Maven 归档叶子的定位（需运行中桌面 app）。
- 目标语言不在当前模型（工作区未加载该扩展名）时 `locate` 返回 false；设计中的「把目标语言纳入模型输入」 deferred（会重置展开态，需单独设计）。
- 由 LSP definition 打开、无 `externalArchive` locator 的 JDK 页无法定位（不从 `jdt:/` 反解）。

## 修正：工作区 tab 切换不自动定位（2026-12-22）

**现象**：切 tab 时外部文件自动定位，但工作区文件不自动定位（用户反馈，要求两者语义一致）。

**根因**：`usePanelDeselect` 的「面板外点击清选中」监听在 document **冒泡**阶段。点击编辑器 tab 属于面板外点击，且 React 18 对离散事件（click）会在事件冒泡到 document 前**同步 flush passive effect**：自动定位的 `locateFile` 刚选中工作区文件，随后 document 监听把它清空。外部树选中态不受 `clearSelection` 影响，所以外部正常、工作区失效。

**修法**：`document.addEventListener('click', handler, true)`（捕获阶段）——先清旧选中，再由 tab 激活驱动的自动定位落下；语义与外部树一致。

**回归**：`UsePanelDeselect.test.tsx` 新增「面板外点击：先清选中，再执行元素自身 onClick」顺序用例（变异验证：退回冒泡阶段必红）；`FilesPanelWrapper.wiring.test.tsx` 新增「面板外 tab 按钮切换工作区 tab 自动定位」用例（断言 `data-selected`，非被 `is_active` 污染的 `aria-selected`）。

## 重构与收尾（2026-12-22）

- **DRY / 边界收敛**：
  - `types.ts` 新增 `ExternalLocateTarget` + `isExternalLocateTarget`，三处手写收窄统一走守卫。
  - `externalLibraryTree.ts` 抽出 `archiveNodeId`（归档节点 id 唯一生成点）、`pathChain`（fs / archive 共用祖先链），删除重复的 `isWithinRoot` 与两份祖先链循环。
  - `useExternalTreeExpansion.ts` 合并 3 个 ref 同步 effect 为 1 个（前端架构约定 3），抽出 `applyExpanded` / `expandId` / `collapseId` / `cacheChildren`，消除 `toggle` / `ensureExpanded` / `retry` / `reload` 重复写入。
  - `useLocateFileInTree.ts` target memo 依赖收敛为原语字段（tab 内容 / isDirty 变化不重建 target）；`useFilesPanelLocate.ts` 自动定位去重改为目标值签名 `locateTargetKey`。
  - `symbolNavStore.ts` 抽出 `displayPathOfUri` / `MAX_VISIBLE_ITEMS` / `nextWorkspaceSearchSeq` / `isCurrentWorkspaceSearch` / `openPaletteState` / `CLOSED_PALETTE_STATE`；`SymbolNavPalette.tsx` 模式文案收敛为 `MODE_COPY: Record<SymbolNavMode, ...>`；`lspKeymapAssembly.ts` 抽出 `addBinding`；`useLspNavigation.ts` 抽出 `requestContext`。
  - `openFile.ts` 已有 tab 的 `virtualUri` / `externalArchive` 补写合并为单次 `updateTab`；`FileViewer.tsx` / `shared/types/tab.ts` inline type import 收敛；`FilesPanelWrapper.tsx` 合并重复的 `workspaceKey` / `tabKey` 并删除孤儿注释。
- **最终验证**：相关 38 个测试文件 / 332 用例通过；`pnpm check:quick` 32/32 护栏全绿（eslint / tsc / fmt / clippy）。

## 独立复核与 Block 修正（2026-12-22）

`trellis-check` 独立复核发现 4 项 Block，均已修复并补回归：

1. **`updateTab` 丢弃 `externalArchive` / `origin`**（`shared/store/editorStore.ts`）：`mergeTabData` 的 file 分支白名单与重建对象补上 `origin` / `externalArchive`（显式携带才覆盖，否则保留原值；显式 `undefined` 仍为清除语义）。回归：`openExternalFile.test.ts`（新建写入 / 已有 tab 仅 locator 补写 / 补写 virtualUri 保留 origin + locator）+ `editorStore.test.ts`。
2. **`pathChain` 硬编码 `/` 导致 Windows 祖先链 id 不匹配**（`externalLibraryTree.ts`）：分隔符跟随根（`root.includes('\\') ? '\\' : '/'`），`leafId` 取链尾；`rootContains` 走 `sameFileAt` + `relativeToRootOrNull`。回归：Windows fs / Windows archive 链用例。
3. **Maven 冷启动归档定位被 `meta.has(archivePath)` 挡死**（`externalLibraryTree.ts` + `useExternalLibrariesTree.ts`）：纯函数只保留注册根门控；`locate` 逐级 `ensureExpanded` 后校验 `getMeta(plan.leafId)`，未命中 / 列举失败返回 false 且不改选中；同时补依赖条目所属父根展开。回归：Maven 冷启动不预展开逐级定位、列举失败不改选中。
4. **归档子节点 id / locator 锚定到不可见 `-sources.jar`**（`externalLibraryTree.ts`）：`archivePath` 只取 `parent.archive?.archivePath ?? parent.rootPath`，不再用 `listing.archiveSourcePath` 生成树 id / locator（后端读取仍走 `effective_archive`）。回归：Maven mock 带 `archiveSourcePath` 时仍断言可见 binary jar。

另修正：
- `useFilesPanelLocate` 暴露 `locateSignal`，`FilesPanel` 向 `FileTreeList` 传工作区 + 外部合并信号（已选中外部叶子再点 Locate 仍滚动）。
- `languageId` 在最长根匹配中消费（同语言根优先，无同语言根回退全部根）。
- `design.md` 同步：外部域以 `selectedPath` 即高亮投影，不另建 active 影子状态。
- 新增 `useFilesPanelLocate.test.ts`；`FilesPanelWrapper.wiring.test.tsx` 增加 Go 外部根真实接线用例（外部行 `data-selected` 且 `read_dir_tree` 从未收到外部绝对路径）。
- 验证：相关 25 文件 / 342 用例通过；全量 related 362 文件 / 3618 用例通过；4 个 worker 启动超时的无关文件单独重跑 4 文件 / 33 用例通过；`pnpm check:quick` 32/32 护栏全绿（vitest related 因环境负载报 4 个 worker 启动超时，非用例失败）。
