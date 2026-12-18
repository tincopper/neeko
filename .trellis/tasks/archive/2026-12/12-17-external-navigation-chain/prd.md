# 外部源码导航链打通

## Goal

把既有碎片通道收敛为完整导航链：项目外目标打开的 tab 恒只读且带来源标识；从外部 tab 内可继续跳转（链式）；Find Usages / references 命中项目外位置可打开；WSL/SSH 环境下预读与代开走目标环境；Rust 缺 rust-src 时失败提示可操作。行为以父任务 design.md 第 4 节契约为准。

## 前置依赖

子任务 12-17-external-roots-registry 已完成（注册表命令、根快照 DTO、前端 store 消费面已就绪或本子任务补前端 store）。本子任务不改探针与注册表模型。

## Requirements

- R2-1 环境分发：preload_navigation_target 与 ensure_document_open 删除硬编码 Local，目标一律经 LspManager::project_exec_target(project_path) 解析（既有兜底回退 Local 的写法沿用 read_preauthorized_target 的同款解析，不另造）。
- R2-2 只读单一推导：navigateToLocation 对落地 tab 的 readOnly 由「目标不在项目根下或为虚拟身份」一处推导，与内容来源（预读/兜底加载）无关；判定只用 fileRef.ts 既有边界函数，不自造归一（红线 12）。同文件跳转与既有 tab 激活路径不变。
- R2-3 references 预授权：新增专用命令 lsp_find_references（与 definition/implementation 同构：发请求、record_navigation_targets 记账、返回结果）；通用 lsp_request 仍不记账（lsp-domain.md 契约 2）。前端 useLspDefinition.findReferences 改走新命令（lspApi 新增薄封装）。
- R2-4 Find Usages 打开：symbolNavStore 确认分支对项目外 filePath 走 loadDefinitionTargetContent 的外部只读通道与 openExternalReadOnlyFile，不再走 openProjectFile；项目内仍走 openProjectFile（既有行为与测试不变）。references peek 预览沿用 loadDefinitionTargetContent（记账后自动生效，不另改）。
- R2-5 来源标识：Tab 数据新增可选 origin（kind/label/rootPath）；外部 tab 打开时按注册表快照最长前缀（在 FileRef 包含关系上）写入；tab 标题旁显示 label 徽标、tooltip 显示根路径与完整文件路径。前端在 lsp feature 新增外部根快照 store（按 projectPath 与 languageId 分桶缓存、ensure 去重加载）；拿不到快照 origin 缺省，不阻塞打开。
- R2-6 失败提示：loadDefinitionTargetContent 不可用且同语言快照有 available=false 条目时，showNavigationFailure 追加其 hint（Rust 缺 rust-src 场景）。

## Acceptance Criteria

- [ ] Go：标准库符号跳入 GOROOT 只读 tab 后，tab 内对另一标准库符号再跳成功（链式两跳真机手测，uri 形态留证：若 gopls/RA 出现非 file scheme，按父 design 第 8 节 spike 记录并在本子任务补归一臂）。
- [x] 预读命中的项目外文件 tab 为只读（单测：useLspNavigation 预读分支断言 readOnly true）；项目内预读仍可编辑。
- [x] Find Usages 列表中项目外条目可打开为只读 tab（单测覆盖 symbolNavStore 分流）；references 目标 uri 经新命令记账后 loadDefinitionTargetContent 可读（后端测试沿用 preauth 既有断言形态）。
- [x] Java：jdt:// 跳转与既有只读行为不变（既有测试全绿）。
- [x] 外部来源标识：编辑器头部 origin chip（label + tooltip 含根路径与完整路径）与面包屑根段可见；项目内无 chip。
  （2026-12-17 用户反馈调整：页签标题旁不再显示 origin 徽标——会挤占文件名；只读语义由 tab 内容承担，页签与文件树行不再显示「只读」文字。）
- [x] Rust 缺 rust-src 模拟（快照含 unavailable 条目）时跳转失败通知含 hint 文案（单测）。
- [x] WSL/SSH：preload 与代开目标为项目环境（代码层断言本地硬编码已消除；真机一例不足则总结明记）。
- [x] check:quick 收尾跑一次并通过；spec 回写 lsp-domain.md（契约 2 补 references 专用命令、预读/代开环境分发）。

## Out of Scope

- 探针与注册表模型变更（子任务 1）；Quick Open 外部索引（子任务 3）。
- 外部文件可编辑提升（推迟）；自动打开任意未授权路径（维持 preauth 门）。

## 完成总结（2026-12-17）

- 后端：`lsp/commands.rs` 新增 `lsp_find_references`（ensure_session → ensure_document_open → textDocument/references → record_navigation_targets → enforce_raw_response_bytes）；`preload_navigation_target` 加目标参数（调用方经 `project_exec_target` 兜底 Local）；`lsp/document_open.rs` 的 `ensure_document_open` 同款环境分发（Local 才做宿主 metadata 预检）；`lib.rs` 注册命令；新增 raw response 字节预算测试。
- 前端：`lspApi.ts` 加 `lspFindReferences`，`useLspDefinition.findReferences` 改走专用命令；新增 `features/lsp/store/externalRootsStore.ts`（分桶缓存/ensure 去重/classify 最长前缀/unavailableHint/jdt 回退 Archive）；`definitionTarget.showNavigationFailure` 支持 hint；新增 `editor/utils/resolveNavigationTarget.ts`（只读单一推导 + origin + hint）与 `editor/utils/navigateToLspLocation.ts`（从 useLspNavigation 抽离，守住 300 行 ratchet，useLspNavigation 390→236 行）；`FileOrigin` 类型进 `shared/types/file.ts` 与 `FileTabData`；TabItem 徽标 + 只读标记、EditorHeader origin chip、breadcrumb 外部根段、FileViewer/FileEditorView 透传；`openExternalReadOnlyFile` 支持 origin；`symbolNavStore` findUsages 外部路由（注入导航端口优先，兜底 loadDefinitionTargetContent + openExternalReadOnlyFile + showNavigationFailure）。
- 测试证据：新增/修改前端测试 87 项全绿（useLspNavigation/useLspDefinition/symbolNavFindUsages/externalRootsStore/definitionTarget/breadcrumb/EditorHeader/TabItem）；后端 `cargo test --lib lsp::commands` 12 passed、`lsp::document_open` 2 passed；clippy 全绿；`pnpm check:quick` 32/32 通过。
- 未验：Go 标准库链式两跳与 WSL/SSH 真机手测未在应用 UI 中执行（本环境无运行中桌面 app 交互），待手测；gopls/rust-analyzer 回跳 uri 形态 spike 未在真机抓包（按代码按 file:// 处理，若出现自定义 scheme 需补归一臂）。
