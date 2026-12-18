# Quick Open 外部文件检索

## Goal

Quick Open（Goto File）能检索自动探测到的外部根文件并只读打开：标准库根全量、依赖缓存仅项目实际依赖子集；项目文件排序在前。本子任务不引入全局文本搜索与文件树形态（父任务 Q1-A 推迟）。

## 前置依赖

子任务 12-17-external-roots-registry 已完成（根与依赖条目快照）；子任务 12-17-external-navigation-chain 已完成 Tab origin 字段与 openExternalReadOnlyFile 的 origin 入参（未完成则本子任务补最小 origin 透传并在总结注明）。

## Requirements

- R3-1 门控列目录命令：后端按 (project_path, language_id, root_path) 列文件；root_path 必须与该项目该语言快照中某 available 根或条目路径精确相等，否则拒绝（红线 8）。列举在项目目标环境执行，上限与截断语义见子任务 design，返回绝对路径加 truncated。
- R3-2 索引范围：SdkStdlib 根全量列；DependencyCache 只列依赖条目（Go 模块目录、Cargo 包目录）逐个列；DependencyCache 根整体与 Archive 根不列。扩展名按插件 extensions 过滤。
- R3-3 前端懒加载：Quick Open 首次以 gotoFile 模式打开时按需加载外部条目（每项目一次、失败静默降级只有项目文件）；语言按项目文件索引的扩展名经既有语言映射推导（不新造语言表）。
- R3-4 展示与排序：条目展示文件名为主、根 label 为辅；结果项目文件在前、外部在后、同组内沿用既有 fuzzy 排序。
- R3-5 打开：外部条目确认走 openExternalReadOnlyFile 并携带 origin（kind/label/rootPath 来自所列根），最近文件记录行为与既有外部打开一致。

## Acceptance Criteria

- [ ] Go 项目 Quick Open 输入标准库文件名（如 testing.go 或 print.go）能命中 GOROOT 条目并打开为只读 tab（真机手测留证说明）。
- [x] 未注册根路径的列目录请求被后端拒绝（单测）；注册根的列举结果均为绝对文件路径且扩展名在插件 extensions 内（单测抽纯过滤逻辑）。
- [x] 条目上限生效：构造超限目录时返回 truncated 为 true 且条数不超上限（单测）。
- [x] 项目文件结果恒排在外部之前（合并排序单测）；无外部命中时界面行为与既有完全一致（既有测试全绿）。
- [x] 外部加载失败（命令不可用/环境无根）时 Quick Open 仍可正常打开项目文件（单测降级分支）。
- [ ] Rust 项目能命中 sysroot 标准库文件与至少一个直接依赖包内文件（直接依赖指条目探针命中者；真机不足则标注）。
- [x] check:quick 收尾跑一次并通过。

## Out of Scope

- 全局文本搜索外部 Scope、文件树 Libraries 分区、符号搜索含库（后续任务）。
- Java Maven 仓库的 Quick Open 索引（无依赖条目探针，导航不受影响，见子任务 1 design）。
- 外部根的监听/增量刷新（外部根变更在下次打开 Quick Open 的新加载周期被重新列举或靠 force，首期按每次项目加载一次处理）。

## 完成总结（2026-12-17）

- 后端：新增 `lsp/external_root_list.rs`（`authorize_root` 门控精确匹配 available 根/条目、Archive 拒绝、`validate_subpath` 防逃逸、`filter_and_cap_files` 扩展名过滤/排序/20000 上限、Local `ignore::WalkBuilder`（spawn_blocking）+ WSL/SSH `find -maxdepth -printf` argv）；`LspManager::list_external_root_files`；薄命令 `lsp_list_external_root_files(project_path, language_id, root_path, subpath?, max_depth?)` 注册进 invoke handler；结果含 `files`/`dirs`/`truncated`（dirs 为子任务 4 文件树预留）。
- 前端：`lspApiTypes` 加 `LspExternalRootListingDto`，`lspApi` 加 `lspListExternalRootFiles`；`fileIndexLoader.ts` 加 `loadExternalFileIndex`（语言经 `getLspLanguageId` 从项目索引推导；只列 SdkStdlib 根 + DependencyCache 条目；按项目缓存、失败不缓存；单根失败跳过）；`quickOpenStore.ts` 加 externalFiles/合并排序（项目在前）/外部确认走 `openExternalReadOnlyFile` + origin；`QuickOpenPalette.tsx` 未改（description 显示 `label · path`）。
- 测试证据：后端 `cargo test --lib external_root_list` 8 passed（门控/子路径/过滤上限/本地列举含子路径深度）；前端新增 `quickOpenExternal.test.ts` 5 项 + `fileIndexLoaderExternal.test.ts` 4 项，既有 quick-open 测试全绿；clippy 全绿；`pnpm check:quick` 32/32 通过。
- 未验：Go 标准库 / Rust 依赖真实项目 Quick Open 手测未在运行中应用内执行（待手测）；未复用 `read_dir_tree` 的原因已记入 design/spec（远程 gitignore 额外调用与单层 2000 上限语义不符）。
