# Design（子任务 4）：External Libraries 文件树节点

## 前端数据与渲染

- 侧车映射而非改 DTO：文件树 store 维护 `externalMetaByNodeId`（节点 id 到外部元数据）的侧车表，后端 FileNode DTO 不变。合成节点 id 用专用前缀 `extlib:`（根为语言加根路径，子项追加相对子路径）；文件身份不走该前缀（路径仍是目标环境绝对 fs 路径）。
- 注入点：根节点子项渲染时追加 External Libraries 节点（工作区条目之后）；快照来自 lsp feature 的 externalRootsStore（按 projectPath 与 languageId 分桶）。项目语言由已加载工作区树的扩展名经 languageMap 推导（与子任务 3 的 loader 同源思路，实现时复用既有推导函数，不新造语言表）。
- 分组：根条目（available 与不可用都渲染，不可用行禁用加 hint）；entries 挂在同 kind 同根路径前缀的 DependencyCache 根之下（无对应根条目时直挂语言组，实现取简单规则）。
- 行渲染：外部行带 kind 小徽标（根行）、文件行带只读锁标记；git 装饰与变更类上下文操作对外部行抑制（与只读语义同源）。

## 列目录泛化（后端，复用子任务 3 命令）

- 子任务 3 的 `lsp_list_external_root_files` 泛化参数：可选 subpath（相对根的子目录，规范化后必须仍在根内）、max_depth（缺省递归上限、树用 1）。Quick Open 调用走递归路径，树走单层路径，两者共用同一门控与 walker。
- Archive 根：命令按根 kind 分支——Archive 时返回 zip 首层条目名（中央目录读取，复用 java_source_materializer 既有 zip 读取面加列条目函数；条目名第一段去重为模块名）；非 Archive 时走文件系统。

## 展开与打开

- 展开根/目录：调泛化命令取子项，组装为子 FileNode（name、is_dir 按条目类型、path 为根路径加 subpath 拼接的绝对路径串）；path 仅作身份与读取地址，不经工作区相对化。
- 展开失败：节点行显示错误加重试入口（点击重试），树其余部分不受影响。
- 文件点击：openExternalReadOnlyFile（带 origin）；目录点击只展开折叠。

## 测试

- store 纯逻辑：快照分组（entries 嵌套、不可用行、空快照不渲染节点）、节点 id 与路径拼接。
- 后端：subpath 越界拒绝（相对根逃逸）、max_depth=1 只回一层、Archive 首层条目（临时 zip 夹具，夹具路径由 tempdir 推导，红线 13）。
- 组件：外部文件行点击触发打开、变更类菜单对外部行不出现、不可用行不可展开。

## 落点（原型映射）

- ① 合成节点位置：`src/features/file/components/FilesPanel.tsx` 在 FileTreeList 的 rows 渲染区追加合成行区（FilesPanelHeader 双行头不动）；rows 派生在 `features/file/hooks/useFilePanelState.ts`，目录缓存复用 `features/file/store.ts` 的 dirs/loadStates。
- ② 行渲染与懒加载：`FileTreeRow.tsx` 与 `fileTreeRowProps.ts` 加外部行标记（徽标/只读锁/不可用禁用）；展开取数分流在 `src/app/dock/wrappers/FilesPanelWrapper.tsx` 的 makeDirLoader（外部路径走门控列目录命令而非工作区 loader）；上下文菜单 `buildContextMenuItems`（useFilePanelState）对外部行分流为空或只读项。
- 快照来源：`features/lsp/store/externalRootsStore.ts`（子任务 1/2 建，本子任务只消费）。
