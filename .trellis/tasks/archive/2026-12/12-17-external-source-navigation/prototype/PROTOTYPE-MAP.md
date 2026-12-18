# 原型映射表（原型元素 → 现有真实文件 → 子任务动作）

原型文件：`external-source-navigation.html`（v2，锚定 Neeko 真实布局绘制）。灰色区域为明确不改部分；编号与原型内圆点、HTML 底部映射表一致。

| # | 原型元素 | 现有真实组件 / 文件 | 子任务 | 动作 |
| --- | --- | --- | --- | --- |
| 1 | 文件树根下 External Libraries 合成节点 | `features/file/components/FilesPanel.tsx`（FileTreeList rows 之后追加合成行区）、`features/file/hooks/useFilePanelState.ts`（rows 派生）、`features/file/store.ts`（dirs 缓存复用） | 子4 | 新增合成行 |
| 2 | GOROOT 分组行、文件行徽标/只读锁、展开懒加载、变更类操作抑制 | `FileTreeRow.tsx` + `fileTreeRowProps.ts`；`app/dock/wrappers/FilesPanelWrapper.tsx` 的 makeDirLoader 按外部路径分流到门控列目录命令；上下文菜单在 useFilePanelState 的 buildContextMenuItems 分流 | 子4（后端列目录为子3泛化） | 修改行渲染与 loader 分流 |
| 3 | 页签 GOROOT 徽标 + 只读锁 | `editor/components/TabBar.tsx` 的 renderTabLeading 传入处 + `TabItem.tsx`；数据类型 `shared/types/file.ts` 的 FileTab 数据加 origin | 子2 | 修改 |
| 4 | EditorHeader 来源 chip；面包屑以根名为首段 | `editor/components/EditorHeader.tsx`（新增可选 origin prop）、`editor/hooks/useBreadcrumbSegments.ts`（splitBreadcrumb 对项目外绝对路径的行为实现时验证） | 子2 | 修改 |
| 5 | Quick Open 外部条目（带徽标、项目文件在前） | `features/quick-open/QuickOpenPalette.tsx`（尽量不动，description 字段已有展示位）、`store/quickOpenStore.ts`、`fileIndexLoader.ts` | 子3 | 修改数据层 |
| 6 | Find Usages 对话框外部行及打开 | `features/symbol-nav/SymbolNavPalette.tsx`（不动）、`store/symbolNavStore.ts` 的 confirm 分流 | 子2 | 修改逻辑 |
| 7 | 底部居中失败提示（含 rust-src hint） | `features/lsp/api/definitionTarget.ts` 的 showNavigationFailure（经 notificationStore 既有通道）；`shared/components/AppToast.tsx` 渲染通道不动 | 子2 | 修改文案来源 |
| 8 | 代码区点符号链式跳转（无新 UI） | `editor/hooks/useLspNavigation.ts`、`useCmdClickGoToDefinition.ts`、`features/lsp/hooks/useLspDefinition.ts`；后端 preload/didOpen 在 `lsp/commands.rs` 与 `lsp/document_open.rs` | 子2 | 逻辑修复 |
| 9 | 注册表快照数据（非界面）及消费 | 后端 `lsp/commands.rs` 的 lsp_external_roots（子1）；前端新 store `features/lsp/store/externalRootsStore.ts`，被 ①③④⑤⑥ 处读取 | 子1 | 新增命令与 store |
| — | 标题栏、dock 栏、FilesPanelHeader、状态栏、编辑器本体 | `layout/TitleBar.tsx`、`app/dock/*`、`FilesPanelHeader.tsx`、`features/status-bar/*`、`FileEditorView.tsx` | — | 不改 |

说明：

- 原型的 Local/WSL/SSH 切换只是演示探针环境分片的开关，不是产品 UI；真实环境由 projectType 与 ExecTarget 决定。
- 注册表快照表是数据形态示意，不是新界面；产品消费面只有编号 1–7 处。
- 子任务 design.md 的「落点」节与本表一致，函数级细节以子任务 design 为准。
