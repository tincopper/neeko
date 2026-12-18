# Design（子任务 2）：外部源码导航链打通

## 后端

- `src-tauri/src/lsp/commands.rs`：preload_navigation_target 加目标参数（由 lsp_go_to_definition / lsp_go_to_implementation 经 manager.project_exec_target(project_path) 解析后传入，与 read_preauthorized_target 同款兜底）；新增 `lsp_find_references`：ensure_session_async、ensure_document_open、send_request_async（textDocument/references，参数含 context.includeDeclaration 以现前端载荷为准）、record_navigation_targets、返回 lsp_result。返回形态与现 findReferences 消费期待对齐，实现时以 useLspDefinition 的解析代码为准，必要时在 lspApi 适配层归一，不改后端既有 definition 响应契约。
- `src-tauri/src/lsp/document_open.rs`：ensure_document_open 内以 manager.project_exec_target(project_path) 取目标（同款兜底 Local），read_file 地址由 Local 改为该目标。needs_backend_open 纯判定不变。
- 命令注册：lib.rs invoke handler 加 lsp_find_references。
- 预授权记账仍只发生在三条专用命令（definition/implementation/references），generic lsp_request 不记账不变。

## 前端

- `src/features/lsp/api/lspApi.ts`：加 lspFindReferences 薄封装；`useLspDefinition.ts` 的 findReferences 改调之。
- 只读推导（`src/features/editor/hooks/useLspNavigation.ts`）：内容就绪后统一计算：jdt uri 为外部；fs 路径以 relativeToRootOrNull(projPath, targetPath) 为 null 判外部。readOnly = 外部或兜底加载 kind 为 external-readonly（两路同源后者被前者覆盖，实现取或集一处）。
- origin：`src/features/editor/hooks/useLspNavigation.ts` 建 tab 前查快照 store 的 classify 结果写入 Tab 数据新字段 origin（共享类型在 shared/types 的 FileTab 数据定义处，实现时定位）；项目内文件不写。Console/Debug 的 openExternalReadOnlyFile 同步支持可选 origin 入参（快速打开子任务将复用）。
- 快照 store：`src/features/lsp/store/externalRootsStore.ts`（zustand，按 projectPath+languageId 键存快照与进行中 promise）。ensure(projectPath, languageId) 调 getExternalRoots（子任务 1 的前端封装）；编辑器挂载该语言文档时触发 ensure（fire-and-forget）；navigate 时先读缓存，无缓存则 await ensure（失败吞掉、origin 缺省继续打开）。classify(path, languageId) 用 pathsContainFile 在 FileRef 上判包含、取最长根路径者，available=false 条目不参与分类但其 hint 供失败提示。
- 徽标渲染：tab 标题渲染处（实现时定位 TabBar/标题组件）origin 存在时显示 label 小徽标，标题元素 title 属性为根路径加完整文件路径；不引入新色彩体系，用既有 muted token。
- Find Usages 打开：`symbolNavStore.ts` confirm 分支：items 保留 uri（usagesItems 加 uri 字段）；确认时若 navigateTarget 无，走 loadDefinitionTargetContent(projectId, projectPath, languageId, uri)——projectPath 经 useProjectStore 按 id 取 path（与 openProjectFile 内部同源取法）；project-file 走 openProjectFile；external-readonly 走 openExternalReadOnlyFile（带 origin 查表）；unavailable 走 showNavigationFailure。implementations 分支不变。
- 失败提示：showNavigationFailure 加可选 hint 参数；useLspNavigation 与 symbolNavStore 的不可用分支在调用前查快照 store 同语言的 unavailable 条目 hint 透传。

## 测试

- 后端：lsp_find_references 记账断言（沿用 manager 层 preauth 测试形态，能独立测的纯部分抽函数单测）；preload/document_open 目标参数为纯传参，断言以代码审查加既有测试全绿为准，手测 WSL 一例记入总结。
- 前端：useLspNavigation 预读外部只读、兜底外部只读、预读内部可编辑三态；symbolNavStore 项目外确认分流；externalRootsStore classify 最长前缀与 unavailable 不参与；useLspDefinition findReferences 改道新命令的 mock 断言。

## 回滚

按改动文件逆序回滚；新命令与旧 generic 通道并存期前端切换为单点，回滚只需切回 findReferences 一处与删专用命令。

## 原型指针

界面评审见父任务 `prototype/external-source-navigation.html` 标注 1-3（徽标与只读锁、面包屑根段、链式跳转高亮）。

## 落点（原型映射）

- ③ 页签徽标：`src/features/editor/components/TabBar.tsx` 的 `renderTabLeading` 传入处与 `TabItem.tsx`；数据类型在 `src/shared/types/file.ts` 的 FileTab 数据加可选 origin（标题字符串本身不动，徽标是并排渲染）。
- ④ 来源 chip：`src/features/editor/components/EditorHeader.tsx` 新增可选 origin prop（缺省不渲染）；面包屑段来自 `editor/hooks/useBreadcrumbSegments.ts` 调用的 `splitBreadcrumb(filePath, projectPath)`，项目外绝对路径的段行为在实现首步验证。
- ⑥ Find Usages：`src/features/symbol-nav/SymbolNavPalette.tsx` 不动，改 `store/symbolNavStore.ts` 的 confirm 分流。
- ⑦ 失败提示：`src/features/lsp/api/definitionTarget.ts` 的 showNavigationFailure 追加 hint 参数（经既有 notificationStore 通道）。
- ⑧ 链式跳转逻辑：`editor/hooks/useLspNavigation.ts`、`useCmdClickGoToDefinition.ts`、`features/lsp/hooks/useLspDefinition.ts`；后端 `lsp/commands.rs`、`lsp/document_open.rs`。
