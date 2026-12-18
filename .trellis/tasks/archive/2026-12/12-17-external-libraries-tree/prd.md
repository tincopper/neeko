# External Libraries 文件树节点

## Goal

像 IDEA 一样在项目文件树根下新增合成的只读节点 **External Libraries**：按注册表根分组展示语言底层/依赖源码目录，逐层懒加载展开，文件点击只读打开。原型见父任务 `prototype/external-source-navigation.html` 标注 6。

## 前置依赖

- 子任务 1（注册表快照 DTO 与前端快照 store 消费面）已完成；
- 子任务 3 的门控列目录命令已完成（本子任务将其泛化为按目录列举所用，见 design）；
- 子任务 2 的 Tab origin 字段就绪时复用，未就绪则打开仅传 origin 缺省并在总结注明。

## Requirements

- R4-1 节点与分组：文件树根节点下，工作区条目之后追加 External Libraries 合成节点（专用图标加计数提示）；展开后按语言快照分组：根节点（label 加 kind 徽标）为一级，DependencyCache 的依赖条目嵌在其根节点之下；无快照（无语言/探测失败）时不渲染该节点。
- R4-2 懒加载：展开根或目录节点时经门控列目录命令按目录 depth=1 取子项（目标环境执行）；加载中与失败有可见状态，失败可重试，不拖垮工作区树；不注册 watcher、不进工作区文件索引。
- R4-3 不可用根：available=false 的根（如缺 rust-src 的 rust stdlib）渲染为禁用态并显示 hint 文案，不可展开。
- R4-4 只读交互：外部文件点击走 openExternalReadOnlyFile（origin 由所列根决定）；外部节点无新建/重命名/删除/拖放入工作区等变更类操作；键盘展开/折叠与既有树一致。
- R4-6 右键菜单（IDEA 式只读操作集，2026-12-17 追加）：顶层给「全部重新探测」；库根/目录/文件给
  打开（仅文件）/ 复制路径 / 复制相对路径（非库根）/ 在文件管理器中显示（仅 Local 且非归档）/
  重新加载 / 重新探测工具链；不可用根额外以禁用项呈现 hint。**不出现**新建、重命名、删除、移动。
- R4-5 Archive 根：JDK Sources（src.zip）/ Maven `-sources.jar` 按 **IDEA 式可浏览库**处理 ——
  展开列模块名，模块 → 包目录 → `.java` 叶子逐层展开，叶子点击只读打开（后端落盘到该语言
  既有源码缓存布局，因此与定义跳转打开是同一个 tab）。无源码的 jar 明确提示。
  （2026-12-17 修订：原「模块以下不验收」改为必须支持 —— 用户实测反馈「jdt 能跳转但树里看不到文件」。）

## Acceptance Criteria

- [x] 文件树根下渲染 External Libraries（多语言快照时计数正确）；展开可见 GOROOT、Module Cache、rust stdlib、JDK Sources、Maven Repository 分组与 kind 徽标。
- [x] 逐层展开 GOROOT 到 fmt/print.go 并点击，只读页签打开（与跳转打开同一形态；来源标识在编辑器头部 chip 与面包屑，页签只显示文件名）。
- [x] rust stdlib 不可用行显示 hint 且不可展开（快照含 unavailable 条目的夹具测试）。
- [x] 展开失败（命令拒绝/环境无根）时树不崩、可重试，工作区文件照常可用（单测降级分支）。
- [x] 外部节点无变更类上下文操作（组件/菜单测试或代码审查证据，其一）。
- [x] 外部节点右键菜单为 IDEA 式只读操作集（打开/复制/定位/重新加载/重新探测），无新建/重命名/删除。
- [ ] WSL/SSH 项目展开列出远程目录（真机一例；无真机在总结明记未验）。
- [x] check:quick 收尾跑一次并通过。

## Out of Scope

- 归档进 Quick Open 索引（沿用既有决策：归档内枚举成本高，入口是跳转）；全局文本搜索联动；外部文件可编辑提升；把外部目录拖入工作区。

## 归档浏览补强（2026-12-17，用户反馈）

**问题**：Java 项目里 jdt 能跳转到 JDK 源码，但 External Libraries 里 JDK Sources 只显示模块名且不可展开，Maven 仓库叶子只有被扩展名过滤后的空目录 —— 「看得见目录、看不见文件」。

**按 IDEA 模型补齐**（`Archive` = 可浏览的库，不是不可展开的合成行）：
- 后端 `lsp/external_archive.rs`（纯逻辑）：`validate_entry`（条目语法防逃逸）、`list_children`（按前缀列一层，目录/文件分列 + 扩展名过滤 + 上限）、`read_entry_bytes`、`list_archive`、`cache_root`、`read_entry`（落盘后读文本）。
- `external_root_list.rs`：Archive 分支改为支持 `subpath`（条目前缀）逐层列举，新增 `archiveDirs` / `archiveFiles` 字段；`archiveModules` 保留（首层模块名）。
- 落盘布局由**插件声明**（`LspPlugin::archive_materializer` + `archive_cache_subdir`，红线 15）：Java 实现 `java_source_materializer::materialize_archive_entry` 复用既有 `java-src-cache` 布局 —— 护栏测试 `archive_browsing_materializes_into_the_same_layout_as_navigation` 钉住「树里点开」与「跳转打开」落同一路径（同一份源码一种身份）。
- 新命令 `lsp_read_external_archive_entry`（薄命令 + 与列举同源门控）。
- 前端：`externalLibraryTree` 归档节点携带 `archive: { archivePath, entryPath }` 上下文，模块/包目录可展开（不再是 disabled 合成行），叶子用合成 id 并标 `jar` 徽标；`useExternalLibrariesTree` 归档 `subpath` 用条目前缀、叶子经归档读取命令落盘后按真实路径只读打开。
- 测试：后端 `external_archive` 7 项 + `external_root_list` 归档三层浏览 + `java_source_materializer` 布局一致性 2 项；前端模型 6 项（含归档展开）+ hook 7 项（含归档逐层展开到 `String.java` 并打开）。

## 收尾重构：一条知识一个判据（2026-12-17）

用户确认功能无问题后，按第一性原理复盘「同一个概念被表述了几次」。四处收敛：

| # | 问题 | 修法 | 风险 |
| --- | --- | --- | --- |
| 1 | `-sources` 后缀两个函数各判一次，**大小写不同**（真 bug：`A-SOURCES.JAR` 被隐藏却仍拼出下载目标） | `source_download::is_sources_stem` 唯一判据，两者派生 | 低 |
| 2 | 扩展名匹配 4 种写法（大小写 / basename 处理各不相同） | `external_archive::{normalize_extensions, matches_extensions}` | 低 |
| 3 | `list_external_root_files` 同一 plugin 查两次 | 一次 resolve，两处取字段 | 极低 |
| 4 | DTO 两个死字段（后端算、前端零消费，26 处测试字面量噪音） | 删 `archive_modules` / `archive_sources_name` | 低 |
| 5 | `useExternalTreeExpansion` 5 份「状态带输入键」样板（297 行贴 ratchet） | `shared/hooks/useScopedState`，降到 228 行 | 低 |
| 6 | `buildExternalChildren` 3 处「先 push 再 `metas[len-1]=` 回填」 | `pushNode(..., extra?: Partial<ExternalNodeMeta>)` | 低 |
| 7 | `find -printf` 是 GNU 扩展（BSD find 报错） | 两次 `-type f/d -print`（POSIX） | 低 |

**未做（记录为决策）**：
- `ExternalRootListing` 判别联合化（三种形态并集）—— 收益是「非法状态不可表示」，
  但要动跨栈 DTO + serde tag + 前端全部消费点，留到需要加第四种形态时再做；
- `versions.rs` 三个解析器合并 —— 它们是**语言知识的命名锚点**，合并会让 builtins 里
  出现「都指向同一函数」的假声明，反而模糊了按语言分化的意图；
- `FileTreeRow` / `FilesPanel` 299 行 —— 内部职责内聚，硬拆只会造出「为行数而拆」的碎片。

**验证**：后端 `cargo test --lib lsp::` 446 通过；前端 `src/features/file|lsp|shared`
2693 通过；`pnpm check:quick` 33/33。

## jar 展开后行重叠（2026-12-17，用户反馈）

**反馈**：Java 项目里展开 Maven jar，`META-INF` / `cn` 各显示两份且互相覆盖。

**根因（不是行高）**：zip 有显式目录条目（`META-INF/`、`cn/`）。`normalize_entry` 剥掉
末尾 `/` 后，`child_of` 把它判成 leaf ⇒ 进 `files`；同一条 `META-INF/maven/…` 又让它
进 `dirs`。同一路径两个集合都有 ⇒ 前端用同一 id 生成两个节点 ⇒ **React key 冲突**
⇒ 两行叠在同一个 `translateY`。

**修法**：
- 后端 `list_children` 跳过 `ends_with('/')` 的条目（目录条目不是文件）；`has_sources` 同样排除；
- 前端 `buildExternalChildren` 加 key 唯一性保险（dirs 优先，files 去重）。

**判据**：`dirs ∩ files = ∅`。护栏：`directory_entries_are_not_listed_as_files`、
`directory_entries_are_ignored_under_prefix`、`real_sources_jar_first_level_has_no_duplicate_entries`（真实 jar）、
前端「归档子项 id 唯一」。

## JDK 版本取不到（2026-12-17，用户反馈）

**反馈**：External Libraries 里 JDK 只显示 `JDK`，没有版本（Go/Rust 正常）。

**根因**：Java 的版本探针声明为 `Script` 形态：
`cat "${JAVA_HOME:-$(dirname $(dirname $(command -v java)))}/release"`。
macOS 上 `/usr/bin/java` 是 **stub**（真实二进制在 `/Library/Java/...` 或 Homebrew 路径），
`dirname dirname` = `/usr`，`/usr/release` 不存在 → 脚本非零退出 → 回退静态 label。
同一探针的 `JavaHome` op 明明已经解析出真实 home，却没用上。

**修法**：`VersionProbe` 新增 `FileUnderRoot { relative }` —— 读**本探针已解析出的
基准路径**之下的文件。`root_label_with_version` 增加 `base` 参数（探针原始候选），
Java 声明改为 `VersionProbe::file_under_root("release")`。

| 判据 | 契约 |
| --- | --- |
| 基准 | 探针**原始候选**（未拼 `path_suffix`），版本文件与根同源 |
| 读取 | 走统一 reader（红线 1/3），失败/二进制回 `None` |
| 失败语义 | 回退静态 label，**不影响根注册** |

**测试**：`file_under_root_version_probe_reads_relative_to_base`（人造 home）、
`real_jdk_home_yields_java_version`（真实 `resolve_java_home` + 真实 `release`，无 JDK 时跳过）。

## 树视图显示库内全部文件（2026-12-17，用户反馈）

**反馈**：External Libraries 展开后只能看到语言源码文件（`.go` / `.java`），
`README.md`、`LICENSE`、`*.properties` 等都被隐藏。

**根因**：`list_root_files` 对所有外部根统一按插件源码扩展名过滤（`filter_and_cap_files`）。
归档内已经放开（上一条反馈），但**文件系统类外部根**（GOROOT / 模块缓存 / Maven 目录）
仍然过滤 —— 两个通道行为不一致。

**修法**：加显式参数 `filter_extensions`，**两个消费者各取所需**，而不是全局放开：

| 消费者 | 取值 | 理由 |
| --- | --- | --- |
| 文件树（`useExternalLibrariesTree`） | `false` | 用户要在库里看到真实内容（文档 / 配置 / 资源） |
| Quick Open 索引（`fileIndexLoader`） | 缺省 `true` | 只收源码；否则 `README.md`、`testdata/` 会污染文件搜索 |

后端 `cap_sorted`（去重排序 + 上限，**不**过滤扩展名）供树视图使用；
`filter_and_cap_files` 保持原语义给索引。命令参数 `filterExtensions: Option<bool>` 缺省 `true`
（向后兼容既有调用方）。

**测试**：后端 `tree_view_lists_every_file_while_index_filters_extensions`
（同一目录：树返回 4 个文件含无扩展名 `LICENSE`，索引只返回 `a.go`）；
前端 hook 断言「树列举必须传 `filterExtensions: false`」（漏传即回归）。

## 文件树行重叠渲染（2026-12-17，用户反馈）

**症状**：External Libraries 展开后，行文字**两两叠在一起**（截图：`META-INF` 与
`com.maven` 重叠、`commons-beanutils` 与 `commons-cli` 重叠）。

**根因**：虚拟列表 `estimateSize` **写死 20px**，而行实际高度是
`text-[var(--font-size)] + leading-normal + py-0.5`（默认字号 12 → 约 22px，字号调大更多）。
虚拟列表先按 20px 排 `translateY`，`measureElement` 修正前所有行就按错误间距堆叠 ⇒ 视觉重叠。
`measureElement` 能纠正，但估计值离实际越远，跳变越明显；字号越大越糟。

**修法**：
- 新增 `features/file/utils/fileTreeRowHeight.ts` —— 行高的**唯一定义处**：
  `ROW_HEIGHT_CSS`（CSS 表达式，行组件用）+ `estimateRowHeight(fontSize)`（虚拟列表用）。
  两处引用同一份常量，不再"靠注释约定同源"。
- `FileTreeRow` / `InlineNameInput` 改为**确定高度**（`height: ROW_HEIGHT_CSS`，不再是 `py-0.5`
  撑开）—— 估计值与实际值相等，`measureElement` 只是校验而非纠错。
- `FileTreeList` 的 `estimateSize` 从 `useConfig((c) => c.appearanceFontSize)` 取值计算
  （**不用 `getComputedStyle`**：渲染期读会强制布局，且字号变化不触发本组件重渲染，
  估计值会停在旧值）。

**测试**：`fileTreeRowHeight.test.ts` 4 项（默认字号 22px / CSS 与估计值同源 /
字号变大估计值必须变大——「仍返回 20」即重叠回归 / 非法字号回退默认）。

**教训**：虚拟列表的 `estimateSize` 是**布局契约**，不是"随便给个近似值"。凡是高度由
CSS 变量（字号）决定的列表，估计值必须与 CSS 同源派生，否则在修正窗口内必然错位。

## 树展示收敛：去徽标、归档全条目、根显示版本（2026-12-17，用户反馈）

**四条反馈**：
1. 行尾不要 `jar` 标识；
2. 归档展开后看不到非源码文件（`META-INF/MANIFEST.MF` 等）；
3. 固定文案 `JDK Sources` 无信息量，应显示版本（IDEA 显示 SDK 名称 + 版本）；
4. 行尾的 `Archive` / `DependencyCache` / `SdkStdlib` 分类徽标全部删除。

**修法**：

| # | 改动 | 落点 |
| --- | --- | --- |
| 1+4 | 删除 `ExternalNodeBadges` 组件与 `FileTreeExternalBadge.kind` / `archiveModule`；行尾只剩下载图标与（tooltip 里的）hint | `FileTreeRow.tsx` / `types/file.ts` |
| 2 | `list_children` **不再按扩展名过滤**：归档内所有条目可见（`.java` / `.class` / `MANIFEST.MF` / 资源）；`extensions` 只用于判定 `has_sources` | `external_archive.rs` |
| 3 | 新增插件数据 `ExternalRootProbe::version_probe`（`VersionProbe::Exec` / `Script` + `VersionParser`）：展示名 = `label + " " + version`。Go 用 `go version`、Rust 用 `rustc --version`、Java 读 `<JAVA_HOME>/release`（`java -version` 打 stderr 且依赖 PATH，不可靠）；探针失败回退静态 label，**不影响根注册** | `plugin/types.rs` / `external_roots.rs` / `builtins/{go,rust_lang,java}.rs` / `builtins/versions.rs` |

**版本解析器集中**在 `builtins/versions.rs`（纯函数 + 单测一次覆盖三种输出形态）：
「该跑哪条命令」仍留在各 builtins 的探针声明（红线 15），通用层只执行与拼接。

**测试**：`versions.rs` 4 项（go / java release / java -version / rustc + 不可解析回退）；
`external_roots` 新增「版本拼接 + 探针失败回退」；`external_archive` 新增
`list_children_shows_non_source_entries_inside_jar`（`META-INF` 下的 `MANIFEST.MF` 必须可见）；
三个 builtin 的探针断言改为「label 是语言名 + 必须声明 version_probe」；
前端模型/行渲染断言改为「不再出现 SdkStdlib/DependencyCache/Archive/jar」。

## 下载状态不可见（2026-12-17，用户反馈）

**反馈**：点击下载后感知不到状态，要转圈动画。

**根因不是「没做 spinner」，而是 spinner 永远不出现**：`downloading` 状态确实写进了
node（`external.downloading`），但 `computeSubtreeFingerprint` 的 `extKey` **漏了这个字段** ——
`FileTreeRow` 由 `React.memo` 按子树指纹浅比较，指纹不变 ⇒ 行不重渲染 ⇒ spinner 永不显示。
上一轮的 hook 测试只断言了 `rows[].node.external.downloading === true`（数据层），
组件测试直接手喂 `downloading: true`，两处都绕过了「指纹 → 重渲染」这一环。

**修法**：
- 指纹补齐外部徽标的**全部展示字段**：`downloading` / `downloadSources` / `downloadHint` /
  `expandable`（此前只有 label/kind/readOnly/disabled/hint/count/syntheticRoot/archiveModule）。
- spinner 视觉加强：`border-2` + `accent-blue`、3.5（原 12px 细环在行内几乎看不见 ——
  那正是「点了没反馈」的观感来源）。

**护栏**：`fileTree.test.ts` 新增「外部徽标每个展示字段都参与指纹」——
逐字段断言指纹变化（`downloading` 翻转必红）。

**教训（通用）**：`React.memo` + 指纹浅比较的组件，任何新增的可视字段都必须同时进指纹。
数据层断言（node 上有值）与组件层断言（手喂 props）**都不覆盖这条链路** ——
必须在指纹层加断言，否则「状态写了但不渲染」是静默的。

## 下载入口收敛为 jar 行尾图标（2026-12-17，用户反馈）

**反馈**：不要「download them」那行文字，直接在 `xxx.jar` 行尾挂一个 download 图标即可；
hover 提示 `Download xxx-sources.jar`；无源码时不需要展开。

**改动**：
- **删掉「无源码提示行」**：无源码 jar 展开后**没有任何子行**（不铺空包目录 —— Neeko 不反编译）。
- **下载图标挂在 jar 行尾**（`ExternalDownloadButton`，仅 `archiveHasSources=false` 时出现）：
  hover 提示 `Download <sourcesName>`，点击下载，下载中变 spinner 且禁用。
- **目录层新增 `downloadableArchives` 字段**（`{path, sourcesName}`）：目录层列举原本不知道
  每个 jar 有没有源码（`archiveHasSources` 是归档层字段）。判据只看**文件列表本身**
  （有没有 sibling `<stem>-sources.jar`）——不 stat 磁盘，远程同样成立。
- **hover 的文件名由后端给**（`archive_sources_name` / `sourcesName`）：命名规则只有
  `source_download::sources_sibling_of` 一处，前端不重拼。
- **下载后刷新父节点**（`reload(entry.parentId)`）再 `toggle(archivePath)`：只 reload 归档
  节点不够 —— 行上的下载图标由父层列举决定，不会自己消失。

**测试**：后端 `partition_archive_containers_splits_expandable_from_downloadable`、
`listing_separates_downloadable_jars_from_expandable_ones`；
前端模型 9 项（无源码不铺子行 / 下载图标在 jar 行 + hover 提示 / 有源码可展开且不单列 sources jar）、
行渲染 9 项（图标 title / 点击只下载不展开 / 点行无动作 / spinner 且禁用）、
hook 15 项（下载后父层刷新为可展开并自动展开 / 失败清状态可重试 / 下载中标记）。

## 交互对齐 IDEA：源码 jar 是内部产物（2026-12-17，用户反馈）

**问题（三条，同一根源）**：
1. 点击下载**没有任何反馈**（`downloadingPath` 只写不读，行上无 spinner）；
2. 下载完**不自动展示**（提示行仍在，用户得再点一次）；
3. 树里同时列出 `demo-1.0.jar` 与 `demo-1.0-sources.jar` 两个节点 —— 用户不知道该点哪个。

**第 3 条是设计错误，不是 UI 细节**：IDEA 里 Maven 依赖**只显示一个 `guava-33.0.jar`**，
展开即包目录；源码 jar 是实现细节。我们把它当独立库列出来，等于把内部布局泄漏给用户。

**修法**：
- **树里只列二进制 jar**：`is_sources_archive()` 过滤掉 `-sources.jar`（后端 `archive_containers`）。
- **浏览时自动解析 sibling 源码 jar**：`effective_archive(binary)` —— 有 `<stem>-sources.jar`
  就用它，没有才用二进制 jar。这是「下载完仍显示无源码」的真正根因：二进制 jar 自己永远
  没有 `.java`，`has_sources` 恒 false ⇒ 下载 → 仍无源码 → 再下载的死循环。
  列举与读取**两条通道都走它**（否则读到的还是二进制 jar）。
- 子节点继承 `archiveSourcePath`（实际来源归档），读取才不会回到二进制 jar。
- **下载中有可见反馈**：`external.downloading` → 行内 spinner（`role="status"`），重复点击被抑制。
- **下载后自动展开**：`reload(archivePath)` 后若未展开则 `toggle`，源码目录直接出现在眼前。

**测试**：后端 `is_sources_archive`（大小写 / 不误判 `sources-demo.jar`）、
`sources_jar_is_hidden_from_archive_containers`、`effective_archive_prefers_sibling_sources_jar`
（含「有 sibling 时 `has_sources` 为 true」的关键断言）；
前端 hook 15 项（下载中标记可见 + 完成后自动展开且提示消失）、行渲染 9 项（spinner + 点击抑制）。

## 下载源码（2026-12-17，用户反馈）

**需求**：无源码的 jar 不要只提示「没有源码」，给一个**下载源码**按钮（IDEA 的 Download Sources）。

**分层（红线 15）**：
- **语言知识**（这个二进制 jar 的源码坐标）= 插件声明 `LspPlugin::source_downloader`；
  Java 实现 `builtins/java_sources.rs`：从本地 Maven 布局反解
  `…/<group 段…>/<artifact>/<version>/<artifact>-<version>.jar`
  → `https://repo1.maven.org/maven2/<group>/<artifact>/<version>/<stem>-sources.jar`。
- **通用机制**（HTTP / 校验 / 落盘）= `lsp/source_download.rs`：SHA-1 校验（Maven 只发布
  `.sha1`，**拿不到校验和就拒绝安装**，不静默放行未校验构件）、64 MiB 上限、原子落盘
  （临时文件 + rename）、**幂等**（目标已存在直接复用，重复点击不重下）、仅 Local。

**关键设计**：
- 源码 jar 落到**与二进制 jar 同目录**的 `<stem>-sources.jar` —— Maven 布局如此，且
  jdtls / 我们的归档浏览都按「同目录 sibling」查找；放别处会「下载成功但浏览仍找不到」。
- 门控与归档列举同源：`archive_path` 必须是注册根之下的可浏览归档文件
  （`looks_like_archive_file` + `is_within_registered_root`）。
- 无源码提示行从**禁用**改为**可点动作**（`external.downloadSources`），点击走下载；
  成功后 `reload(archivePath)` 重新列举该归档，提示行立即换成真实源码条目。
- 失败走通知（不静默），并清空下载中状态以便重试。

**已知限制（明确记录）**：只支持标准 Maven 布局；Gradle 缓存与私服构件反解出的中央仓库地址
会 404 —— 错误文案说明「可能来自私服，请手工放置 sources jar」。

**测试**：后端 `lsp::source_download` 5 项（同目录 sibling / SHA-1 两种格式 / 幂等 /
失败不留半截文件 / 远程拒绝）+ `java_sources` 5 项（标准布局 / classifier / sources 自身 /
非 Maven 布局 / version 与父目录不符）；前端模型 8 项（下载提示行）、行渲染 8 项（点击走下载通道）、
hook 14 项（下载后重新列举且提示消失 / 失败清空状态）。

## Maven 仓库 jar 可浏览（2026-12-17，用户反馈）

**Bug**：Maven Repository 展开到底只有一串空目录，`.jar` 文件根本不出现（更别说查看）。

**根因**：依赖缓存根走文件系统列举，源码扩展名过滤（Java = `java`）把 `.jar` 全滤掉；
且注册表里 Maven 仓库是 `DependencyCache` 根，`authorize_root` 只认「注册根/条目精确相等」，
jar 自身不是注册条目 —— 即使列出来也过不了门控。

**修法（IDEA 的 jar 库模型）**：
- 插件数据 `LspPlugin::archive_file_extensions`（Java 声明 `["jar"]`，红线 15）；
  `split_archive_containers` 在源码过滤**之前**把归档文件摘出来，进 DTO 新字段
  `archiveContainers`（与 `files` 互斥）。
- 前端把 `archiveContainers` 渲染为**可展开的文件节点**（`is_dir=false` + `external.expandable`）：
  行渲染展开箭头，点击是**展开**（jar 是二进制，不能当文本打开）。
- 门控扩展：`looks_like_archive_file`（形态）与 `is_within_registered_root`（权限）分离
  —— 归档路径必须是**某个 available 注册根之下**（路径边界判定，`/a/bc` 不被 `/a/b` 命中）；
  命中则 `archive_file_root()` 合成 `Archive` DTO 复用既有归档浏览。列举与读取两条通道同规则。
- 展开归档内的节点一律用**归档路径**做门控 `rootPath`（嵌套归档的 `meta.rootPath` 仍是外层根）。
- **无源码 jar**（只有 `.class`）：后端 `has_sources` 判据 → `archiveHasSources=false`；
  前端给**一条禁用提示**（`No source entries (compiled classes only)`）而不是铺空包目录
  （IDEA 会反编译 `.class`，Neeko 不反编译 —— PRD R4-5 要求明确提示）。

**测试**：后端 `split_archive_containers`（摘出 jar / 未声明扩展名行为不变）、
`dependency_cache_root_surfaces_jars_as_archive_containers`（jar 不进 `files`）、
`is_within_registered_root_uses_path_boundary_not_bare_prefix`、
`binary_jar_reports_no_sources_while_sources_jar_does`；
前端模型 8 项（jar 可展开节点 / 无源码禁用提示）、行渲染 7 项（jar 点击展开不打开文件）、
hook 12 项（展开 jar 门控传归档路径 + 打开 `.java` 传归档路径）。

**顺带**：`FileTreeRow` 涨到 306 行 → 抽 `ExternalNodeBadges` 组件（283 + 45 行）。

## 切换项目串数据修复（2026-12-17，用户反馈）

**Bug**：切换项目时 External Libraries 会把前一个项目的库树带过来显示。

**根因（两条独立路径）**：
1. `useExternalSnapshotModel` 只在「无项目/无语言」时 `setModel(EMPTY)`；切到另一个**有语言**的项目时，
   旧模型一直渲染到新项目 `ensure()` 完成（异步窗口内可见旧项目的 GOROOT/Module Cache）；
2. `useExternalTreeExpansion` 的复位写在 `useEffect(..., [resetKey])` —— effect 晚一帧，
   新项目首帧带着旧项目的展开态 / 子项缓存 / 懒加载元数据（`extraMeta`）渲染；
   此外 `rescanLanguages` 会把 `snapshotsRef` 里**旧项目**的快照并进新项目的重探结果。

**修法：状态带输入键，键不匹配即视为空**（陈旧数据在类型/派生层不可表示，不靠 effect 抢时序）：
- `useExternalSnapshotModel`：`ModelState { key, model }`，`inputKey = projectPath + languagesKey`；
  派生 `model = state.key === key ? state.model : EMPTY`。快照表也绑定 key，`rescanLanguages`
  只在 key 匹配时复用，否则从空表开始（不跨项目合并）。
- `useExternalTreeExpansion`：展开态 / 子项 / 加载态 / 选择态 / extraMeta 全部 `Scoped<T> { key, value }`，
  派生时 `state.key === resetKey ? state.value : EMPTY`；写入助手永远写「当前键」的槽位，
  删掉复位 effect（不再依赖时序）。

**测试**：
- `useExternalSnapshotModel.test.tsx` 3 项：切项目时新快照悬挂窗口内模型为空、语言集合变化同样换模型、
  切项目后 `rescanAll` 不把上一个项目的根并进来；
- `useExternalLibrariesTree.test.ts` 增至 11 项：切项目后行列表为空 → 新快照到达后只显示新项目根，
  且旧项目的展开态没有被带过来。

## 右键菜单（2026-12-17，用户反馈）

**需求**：External Libraries 支持右键操作，参考 IDEA。

**IDEA 模型**：库是只读的 —— 右键只给非破坏性动作（跳转/打开、复制路径、在文件管理器中显示、
重新加载、编辑库设置），**没有**新建/重命名/删除/移动。本实现照此建模：

| 节点 | 菜单项 |
| --- | --- |
| 顶层 External Libraries | Rescan Toolchains（全部语言重探） |
| 库根（可用） | Copy Path / Reveal in File Manager（仅 Local）/ Reload / Rescan Toolchain |
| 库根（不可用） | Copy Path / 禁用项呈现 hint / Rescan Toolchain（装好缺失组件后的唯一出口） |
| 目录 | Copy Path / Copy Relative Path / Reveal（仅 Local 非归档）/ Reload / Rescan |
| 文件 | Open in Editor / Copy Path / Copy Relative Path / Reveal（同上）/ Reload / Rescan |
| 归档节点 | 无 Reveal；Copy Path 给 `archive!/entry` 合成形态（诚实标注不在磁盘上）；Reload Archive |

**关键设计**：
- 纯函数 `features/file/utils/externalLibraryContextMenu.ts`（可 100% 单测，`meta === null` = 顶层）；
- `disabled: true` 的菜单项**不带 action**（`ContextMenuItem` 类型上互斥，禁止编造 `() => undefined`）；
- 重新探测走 `useExternalRootsStore.refresh`（`force=true`），**只替换命中的语言**、保留其余语言快照，
  且**保留展开态与已加载子项** —— 重探只刷新根表，不该让面板整体折叠；
- 分流在 `useFilesPanelExternalTree`：外部节点开自己的菜单（`externalMenu` 状态），工作区节点仍走
  `useFileContextMenu`（含新建/重命名/删除），两套语义不混。

**行数 ratchet 重构**（`useExternalLibrariesTree` 曾涨到 368 行、`FilesPanel` 到 313 行）：
按职责拆出 `useExternalSnapshotModel`（快照 → 模型 + 重探）、`useExternalTreeExpansion`
（展开态/子项缓存/选择态）与 `FilesPanelContextMenus`（两套菜单渲染）；最终
182 / 94 / 212 / 54 / 299 行，全部 ≤300。

**测试**：`externalLibraryContextMenu.test.ts` 6 项（顶层/库根/文件/不可用根/远程/归档）、
`useExternalLibrariesTree.test.ts` 增至 10 项（rescan 保留展开态、rescan 未知路径退化全部重探、
reload 重新列举）、`useFilesPanelExternalTreeMenu.test.tsx` 5 项（分流 + 无变更类项 + Rescan 路由 +
顶层全部重探 + 关闭）。

## 完成总结（2026-12-17）

- 后端：`lsp/external_root_list.rs` 泛化（`list_root_files` 接收 `ExternalRootDto` 按 kind 分支；Archive 根走 `list_archive_modules` 读 zip 中央目录取首层模块名，subpath/远程归档返回 InvalidInput；`archive_modules` 字段）；门控允许 Archive（仅模块名列举）；新增 zip 夹具测试（tempdir）与单层/子路径测试（共 9 项）。
- 用户反馈调整（2026-12-17）：文件树外部文件行不显示「只读」文字（只读由打开的 tab 承担）；顶层 `extlib:root` 纳入 `hasExternal` 修复点击无反应。
- 前端：`shared/types/file.ts` 加 `FileTreeExternalBadge` + `FileTreeViewNode.external`，`computeSubtreeFingerprint` 纳入 external 字段；新增 `features/file/utils/externalLibraryTree.ts`（纯模型：顶层 `extlib:root` + 库根一级 + DependencyCache 条目嵌套 preset + 孤儿条目直挂 + 不可用根 disabled/hint + `buildExternalChildren`）；新增 `features/file/hooks/useExternalLibrariesTree.ts`（快照加载/逐层懒加载 subpath+maxDepth=1/失败 dir_state=error 可重试/只读打开带 origin/选择态）与 `useFilesPanelExternalTree`（FilesPanel 接线：合并行 + 回调分流 + 外部节点菜单抑制 + ref 保持回调身份稳定；快照键用项目根路径而非 worktree 路径）；`FilesPanel.tsx` 接线（300 行，未超 ratchet）；`FileTreeRow.tsx` 渲染外部徽标/kind/计数/只读/禁用 hint，禁用行不响应点击，外部行不可拖拽。
- 测试：新增 `externalLibraryTree.test.ts` 5 项、`useExternalLibrariesTree.test.ts` 5 项、`FileTreeRowExternal.test.tsx` 6 项；`npx vitest run src/features/file` 全量 16 文件 165+ 项通过（收尾统一再跑）。
- 未验：WSL/SSH 真机展开远程目录未验；应用内 Go 项目逐层展开到 print.go 的 UI 手测未执行（hook/模型/行测试覆盖了等价路径）。
- 与 design 偏差：FilesPanel 行接入采用独立外部树模型 + 回调分流（不改 `useFileStore` 的 dirs/expandedDirs），侧车元数据放在 hook 内部 Map（未进 store）；Archive 模块为不可展开合成行（符合 Out of Scope）。
