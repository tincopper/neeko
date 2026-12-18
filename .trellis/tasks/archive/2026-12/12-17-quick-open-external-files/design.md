# Design（子任务 3）：Quick Open 外部文件检索

## 后端

- 命令 `lsp_list_external_root_files(project_path, language_id, root_path, subpath?, max_depth?)` 放 lsp/commands.rs（薄层：校验必备参非空、调度 manager），注册进 invoke handler。返回结构：files（绝对路径字符串列表）、truncated（bool）。参数分工：Quick Open 走 subpath 缺省加递归深度上限；子任务 4 的文件树走 subpath 为已展开目录、max_depth=1，两用同一门控（Q5）。
- 门控（在 manager 的 external_roots 服务内）：取快照（缓存无则按子任务 1 的 resolve 逻辑触发，force=false）；root_path 与快照中 available 的根或条目 path trim 尾斜杠后精确等值比对，不等即 InvalidInput。比对为字符串相等（注册表路径与入参同源于快照 DTO），不做包含判定；subpath 规范化后必须仍在 root_path 之内（防 `..` 逃逸，红线 8）。Archive 根不在本命令的文件系统列举范围（子任务 4 分支处理）。
- 列举实现（实现第一步先现查 file 域 services::read_dir_tree 的签名与 scope 处理再定死）：
  - 首选复用：若其核心接受 FileAddress 加 FileAccessScope::Trusted 的绝对根，则直接调用并把返回树展平为文件路径（深度上限参数沿用 quick-open 既有 12）；
  - 不能复用时在本域实现：Local 用 ignore::WalkBuilder（配置对齐 search 域 engine_local：不跟随符号链接、深度 12、结果排序），WSL/SSH 用 collect 的 find 加 -type f（argv 直传 root_path，禁止拼 shell 串，红线 1）。
- 过滤与上限（纯函数，单测覆盖）：扩展名须在对应插件 extensions 内（大小写不敏感）；每根上限 20000 个文件（常量置于 external_roots.rs），超限截断并 truncated=true；目录与非普通文件不收。
- 可列范围由调用方（前端）按快照选根：SdkStdlib 根、DependencyCache 条目；后端不按 kind 再过滤（门控只认快照命中），范围策略留在前端与本子任务验收一致即可——但后端拒绝清单外根的门不可绕。

## 前端

- `fileIndexLoader.ts`：新增 loadExternalFileIndex(projectId, projectPath)：从既有项目文件索引推导语言集合（扩展名经 languageMap 的 resolveLspLanguageId 与 isLspAvailable，唯一化）；每语言经 externalRootsStore.ensure 取快照（子任务 2 的 store），对可列根逐个调 lspListExternalRootFiles；汇总为条目 {path, label, rootPath, kind}。按 projectId 缓存 promise（失败缓存失败结果为空并允许下次打开重试一次的语义，实现取模块级 Map 存 promise，失败后删缓存）。任何一步失败返回值为空列表，不抛出（调用方降级）。
- `store/quickOpenStore.ts`：state 加 externalFiles；open/gotoFile 时触发 loadExternalFileIndex 并在完成后 recompute；recomputeItems 改为项目与外部两路 fuzzy 后拼接（项目在前）再按既有展示上限截断；条目类型加 kind 判别（project/external）与展示字段（外部条目 description 为根 label 加根路径）。
- 确认打开：external 条目走 openExternalReadOnlyFile 并传 origin（kind/label/rootPath）；project 条目走既有 openProjectFile 路径不变；recent 模式不受影响。
- lspApi 加 lspListExternalRootFiles 薄封装与返回类型。

## 测试

- 后端纯函数：扩展名过滤（含大小写与无扩展名）、上限截断与 truncated、排序确定性；门控：未命中根拒绝（以快照纯数据构造仓储断言，不依赖真机命令）。
- 前端：合并排序项目在前、外部分支确认调用 openExternalReadOnlyFile、加载失败降级后项目文件可打开、语言推导从索引扩展名唯一化。
- 手测：Go 标准库命中、Rust 直接依赖命中（不足标注）。

## 回滚

前端懒加载为增量入口，摘除触发调用即回既有行为；后端命令可保留无害，回滚含删命令注册。

## 原型指针

界面评审见父任务 `prototype/external-source-navigation.html` 标注 4（Quick Open 项目在前、外部带徽标与只读锁、路径前缀随环境切换）。

## 落点（原型映射）

- ⑤ Quick Open：`src/features/quick-open/QuickOpenPalette.tsx` 尽量不动（条目已有 label 与 description 展示位，外部条目把根 label 放 description）；改动集中在 `store/quickOpenStore.ts`（合并与排序）与 `fileIndexLoader.ts`（懒加载外部索引）。
- 后端命令仍按本 design 的 lsp_list_external_root_files（含子任务 4 泛化参数）。
