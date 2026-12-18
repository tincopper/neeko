# 外部源码导航：VS Code / GoLand(JetBrains) / 三语言 LSP 实现调研

> 任务：`.trellis/tasks/12-17-external-source-navigation` · 2026-12-17 调研
> 方法：以一手文档/源码为准（VS Code 官方 docs、JetBrains Help、eclipse.jdt.ls 源码、rust-analyzer Book），
> 本机实测仅用于量级参考（GOROOT/pkg/mod/sysroot 大小）。无法从一手来源核实之处统一标 **[推断]**，见 §5 未决项。

## TL;DR 对照

| 维度 | VS Code | GoLand / JetBrains |
| --- | --- | --- |
| 工作区模型 | 单文件夹或多根（`.code-workspace` 的 `folders[]`），从哪都能选根 | Project = Modules + Content Roots + SDKs + Libraries（分层：全局/项目/模块） |
| 打开工作区外文件 | 编辑器按 URI 打开任意文件；加入工作区靠手动 Add Folder（多根） | Goto 直接打开；编辑触发 Non-Project Files Protection 对话框 |
| 跳转到外部定义 | LSP 返回 `file://` 即开（GOROOT/node_modules 均然）[推断] | 项目作用域优先，结果里项目元素排在非项目元素前（一手） |
| 全局搜索 | ripgrep，仅工作区文件夹，`files.exclude`/`search.exclude` 默认排除 `node_modules` 等 | Scope 决定范围；预定义 `Project and Libraries` = 内容根 + 库 + SDK |
| Quick Open / Go to Symbol | 仅工作区文件索引（+最近打开）[推断] | Search Everywhere 默认项目内，勾 `Include non-project items`/`All Places` 才含外部 |
| 树（Explorer/ProjectView） | 只显示工作区根 | 只显示内容根；外部库在 Dependencies 下可见 |
| 只读 | 无专门保护（文件系统可写即可写）[推断] | 库文件默认只读 + Reader mode；外部文件编辑需逐级授权 |
| 远程 | `vscode-remote://wsl+/ssh-remote+...` authority + 远程装 VS Code Server，扩展在目标环境跑 | SDK 强制同环境（WSL 盘只能选 WSL 里的 SDK，跨环境报错） |
| 无源码的库 | 靠 LSP 内容提供者（如 vscode-java 的 `jdt://`）[推断] | 内置 Fernflower 反编译 `.class` 为只读视图，不落盘生成 `.java` |

一句话：**VS Code 的「工作区」是搜索/索引边界，不是编辑器打开边界；JetBrains 的「作用域(Scope)」是显式集合，SDK/Library 是带分类的一等公民。** Neeko 应取 JetBrains 的分类法 + VS Code 的多根机制。

---

## 1. VS Code

来源：[What is a workspace](https://code.visualstudio.com/docs/editing/workspaces/workspaces)、
[Multi-Root Workspaces](https://code.visualstudio.com/docs/editing/workspaces/multi-root-workspaces.md)、
[Basic Editing（Search）](https://code.visualstudio.com/docs/editing/codebasics.md#search-across-files)、
[User Interface](https://code.visualstudio.com/docs/editing/getting-started/userinterface.md)、
[Workspace Trust](https://code.visualstudio.com/docs/editing/workspaces/workspace-trust)、
[Remote Overview](https://code.visualstudio.com/docs/remote/remote-overview) / [WSL](https://code.visualstudio.com/docs/remote/wsl) / [SSH](https://code.visualstudio.com/docs/remote/ssh)。

### 1.1 工作区与多根（外部路径进工作区的唯一机制）

- 工作区 = 一个窗口打开的**一个或多个文件夹**集合；单文件夹是常态，多根是高级模式。
- 多根用 `.code-workspace` JSON 列出文件夹，路径可用相对或绝对；`name` 可覆盖 Explorer 显示名：
  ```json
  { "folders": [ { "name": "Product", "path": "vscode" }, { "name": "Documentation", "path": "vscode-docs" } ] }
  ```
- 加入方式：File > Add Folder to Workspace、拖文件夹到 Explorer、原生多选打开、`code --add <dirs>`。
  原文：「you can pick folders from anywhere to add to the workspace」——**没有「库根」概念，外部目录只能冒充一个普通根文件夹**。
- 加第二个文件夹时自动生成 UNTITLED WORKSPACE（后台维护 untitled.code-workspace）。
- 设置三层：User < Workspace(.code-workspace) < Folder(.vscode/)；仅 resource 类设置按文件夹生效，编辑器级设置互斥。

### 1.2 打开工作区外文件 / 跳转到外部定义

- Explorer 只显示工作区根；`files.exclude` 隐藏文件/文件夹（默认含 `.git` 等），
  `explorer.excludeGitIgnore` 可叠加 `.gitignore`。工作区外的文件不在树里，只能靠 Open File 对话框、
  拖放（拖到空 Explorer = 打开文件；拖到已有 Explorer = 复制进去）、`code --goto` 或**跳转结果**打开。[推断：拖放/对话框行为见 User Interface 页 Tip；「跳转打开」未找到一手成文]
- 多根时：全局搜索跨根并按文件夹分组；标签名冲突时显示文件夹名；Quick Open 列表带文件夹名。
- **Go to Definition 打开 GOROOT / GOMODCACHE 文件**：VS Code 编辑器以 URI 为寻址单位，
  LSP 返回的 `file:///usr/local/go/src/fmt/print.go` 会被直接开成普通编辑器，
  工作区成员身份不参与「能否打开」判定。[推断：官方文档未成文描述此行为；机制上由 `vscode.workspace.openTextDocument(uri)` 可证，属普遍已知行为]
- 归档/虚拟内容（如 jar 内类）VS Code 本身不处理，依赖扩展注册 `TextDocumentContentProvider`
  提供文本（如 vscode-java 的 `jdt://`，见 §3.3）。[推断]

### 1.3 全局搜索（Ctrl+Shift+F）、Quick Open（Ctrl+P）、文件树

| 入口 | 范围（一手） | 排除机制 |
| --- | --- | --- |
| 全局搜索 `workbench.view.search` | 「search over all files in the currently opened folder」，多根时跨根分组 | ripgrep 实现；`files.exclude` + `search.exclude`（默认排除 `node_modules` 等）；`search.useIgnoreFiles` 默认尊重 `.gitignore`/`.ignore`；**`!` 例外**可单独放行被排除目录里的子路径（`{ "!node_modules/@types": true }`，例外还覆盖 Quick Open 的文件搜索） |
| Search 的「files to include」 | glob 相对工作区文件夹求值（如 `./project1/**/*.txt` 只搜某根） | 「Use Exclude Settings and Ignore Files」开关关掉后连 `node_modules` 也搜（性能事故源，官方有排障节） |
| Quick Open `workbench.action.quickOpen` | 工作区文件按名搜（+最近文件循环） | 受 exclude 例外影响；官方 Tips 页只说「quickly search and open files」未界定范围[推断：仅工作区索引] |
| Explorer 文件树 | 仅工作区根，`files.exclude` 可隐藏 | — |

关键点：**搜索与 Quick Open 的索引范围 = 工作区根集合**。想搜 GOROOT/pkg/mod，
VS Code 的官方答案只能是把该目录 Add Folder to Workspace（多根），没有「顺带搜库」的轻量开关。
这正是 JetBrains Scope 要解决的问题（§2.3）。

### 1.4 远程（WSL / SSH）

- 远程窗口以 authority URI 寻址：`code --remote wsl+Ubuntu /home/jim/projects/c`、
  `--folder-uri vscode-remote://wsl+Ubuntu/...`、`--file-uri ...`（有扩展名默认当文件，无扩展名默认当文件夹）。
- 扩展在远程装 VS Code Server（独立于远程已有的 VS Code 安装），命令与扩展直接在 WSL/SSH 目标机跑，
  「No source code needs to be on your local machine」。SSH 扩展明说连上后可交互远程文件系统任意位置。
- 对 Neeko 的含义：**路径寻址必须带环境 authority**。`$GOROOT/src` 要在 gopls 所在环境（远程）解析，
  本地同名路径毫无意义。GoLand 2026.3.2 起的强制同环境规则（§2.2）是同一教训的另一实现。

### 1.5 只读与安全

- Workspace Trust：打开陌生文件夹默认 Restricted Mode（禁用任务/调试/扩展自动激活），手动信任才全开；
  信任按文件夹授予。安全模型管的是「文件夹可信度」，不是「单文件可写性」。
- 已打开的外部文件在 VS Code 里**默认可编辑**（无 Non-Project Protection 对话框）；[推断：未找到反证文档]
  在 pkg/mod、GOROOT 里手滑改源码的风险 VS Code 不设防，靠文件系统权限与用户自觉。
- 性能防线在搜索侧：`search.followSymlinks=false` 防循环符号链接把工作区外的巨型目录拖进来；
  关掉 exclude 开关搜 `node_modules` 被官方列为搜索变慢/ripgrep 占满 CPU 的头号原因。

---

## 2. GoLand / JetBrains

来源（2026.3 版 Help，均为 Markdown 版直达页）：
[GOROOT and GOPATH](https://www.jetbrains.com/help/go/configuring-goroot-and-gopath.html.md)、
[Source code navigation](https://www.jetbrains.com/help/go/navigating-through-the-source-code.html.md)、
[Configuring content roots](https://www.jetbrains.com/help/go/configuring-content-roots.html.md)、
[Scopes and file colors](https://www.jetbrains.com/help/go/configuring-scopes-and-file-colors.html.md)、
[Read-only files](https://www.jetbrains.com/help/go/read-only-files.html.md)、
[Non-Project Files Protection](https://www.jetbrains.com/help/go/non-project-files-access-dialog.html.md)、
[Build constraints and vendoring](https://www.jetbrains.com/help/go/configuring-build-constraints-and-vendoring.html.md)、
[IntelliJ: Libraries](https://www.jetbrains.com/help/idea/library.html.md)、
[IntelliJ: SDKs](https://www.jetbrains.com/help/idea/sdk.html.md)、
[IntelliJ: Bytecode decompiler](https://www.jetbrains.com/help/idea/decompiler.html.md)、
[IntelliJ: Search Everywhere](https://www.jetbrains.com/help/idea/searching-everywhere.html.md)、
[IntelliJ: Find Usages](https://www.jetbrains.com/help/idea/find-highlight-usages.html.md)、
[IntelliJ: Search in project](https://www.jetbrains.com/help/idea/finding-and-replacing-text-in-project.html.md)、
[Shared indexes](https://www.jetbrains.com/help/go/shared-indexes.html.md)。

### 2.1 Project Structure：SDK / Library / Content Root 三层分类

- **SDK**：全局定义（一次装好、多项目/模块复用），指向安装目录（含二进制、源码、文档）。
  模块可独立指定 SDK 或继承 Project SDK。JDK 即此类。
- **Library**：分全局（`options/applicationLibraries.xml`，IDE 配置目录）、项目（`.idea/libraries/`）、
  模块（模块 `.iml`）三级；定义后须 Add to module dependencies 才可用。
- 库内容按 **Classes / Sources / Documentation / Native Libraries** 分类，IDE 自动归类
  （选一个 jar 自动识别），猜不出时弹窗让用户选。**「源码附加」= 给库加 Sources 分类条目**
  （如 Maven 下载时勾 Source files / Javadoc，产物即 `-sources.jar`）。
- **Exclude library items**：可临时排除库里的文件夹/归档/归档内文件夹 —— 被排除的类不进补全、
  引用显示未解析，但**编译仍用整个库**。「排除」是索引/可见性开关，不是依赖开关。
- **Content Root**：把任意文件夹「附加」为项目内容（Project Structure > Add Content Root），
  这是用户自己代码的扩张方式，与 Library 无关。
- 从 Maven 仓库直接下载库（带传递依赖/源码/javadoc 可选）连构建工具都不用——库是独立于 Maven 的概念。

### 2.2 Go 侧：GOROOT（SDK）+ GOPATH 索引开关 + vendoring

- `Go | GOROOT` 定义 Go SDK：「Ensure the selected folder includes both `bin` and `src` directories」
  —— 即 SDK 根必须含 `src/`（stdlib 源码根）。支持选本地、下载、asdf 托管多版本。
- **环境一致性（2026.3.2 起，一手）**：GOROOT 列表与自动设置只用「项目所在环境」的 SDK；
  WSL 项目只能看到 WSL 发行版里的 SDK，选跨环境文件夹直接报错。
- `Go | GOPATH` 分 Global/Project/Module 三级作用域，**按模块路径 → 项目路径 → 全局路径**顺序查；
  环境变量的 GOPATH 以「Use GOPATH defined in system environment」追加。
- **「Index entire GOPATH」开关（本调研最相关的一手证据）**：「Select *Index entire GOPATH* if you need
  code completion and navigation for packages in GOPATH. Leave it cleared to limit indexing to your
  project and its vendored packages.」—— 即 GOPATH 里的包默认**不索引**，需要导航时用户显式开启全量索引。
  这是「懒索引巨型根」与「按需开启」的产品化先例。
- 模块缓存在 `$GOPATH/pkg/mod`（除非设 `GOMODCACHE`），一手文档明写；
  vendoring 开启时用项目 `vendor/`（`Enable vendoring support automatically`，检测到 `vendor/` 即启用），
  关闭时 GoLand 以 `-mod=mod`/`-mod=readonly` 跑 Go 工具、走模块缓存。

### 2.3 Scope：「Search in libraries」的实现机制

- Scope = 命名的文件集合表达式（目录/模式/取反，可递归包含/排除），用于搜索、检查、重构、版权等几乎一切操作。
- 预定义 Scope 里与外部源码相关的一条（原文）：**Project and Libraries**:
  「includes all files within the project content roots and also all module dependencies (libraries and SDKs)」。
- 各入口如何用：
  - Go to Declaration/Implementation：「look for implementations in the project scope first.
    Search results display project elements before non-project elements」（排序原则：项目优先）。
  - Find in Files：过滤器可选 Module / Directory / Scope；Find Usages 有 Scope 字段（可自定义，
    如只搜 Open Files 或排除测试文件）。
  - Search Everywhere（双击 Shift，IntelliJ）：默认只搜项目内；再按一次选 `Include non-project items`，
    或其他标签页选 `All Places`，结果才扩展到外部项。
- 本质：**外部源码不是被「索引到工作区」，而是被「当前操作的 Scope 包含」**——集合表达式而非文件夹成员资格。
  新增外部根（SDK/Library/自定义 Scope 目录）后，Find/Goto/Usages 立刻能达，无需重建工作区。

### 2.4 索引（Project Analysis）与「排除」

- 索引两阶段：Scanning files（不可暂停）→ Analyzing（可暂停不可取消）；进度在状态栏。
- 目录可标 `Mark Directory As | Excluded`：不索引（智能功能不可用）但**仍留在项目里**；
  也可按名称模式排除（`;` 分隔，只匹配文件名，目录命中则整树排除），模式只作用于内容根内。
- Shared Indexes：一次生成、跨机复用（须同 IDE 版本，可跨 OS）—— 大型根（SDK/共享库）的索引
  成本摊销方案；命令行工具可先测收益（`boost`）再决定是否纳入。**这是 GOROOT/pkg/mod 懒索引的现成先例。**

### 2.5 只读、Reader mode 与 Non-Project Files Protection

- 「Library files in GoLand are normally read-only by default... GoLand applies Reader mode to library
  files by default」；库文件甚至不显示状态栏锁图标（没有「解锁」的概念）。
- 触发保护弹窗的场景：编辑非项目文件（SDK 源码、外部源码）——「intentionally protected from modification」。
  弹窗三选项：`This file` / `All files in this directory` / `Any non-project file`（逐级放大授权范围），
  或一劳永逸地把目录加为 Content Root。`vendor/` 目录编辑有专门流程（弹窗后点「Add <package> to the project」）。
- 其他只读锁不可解锁的原因：反编译的类、>2.5 MB 的文件（「too large for editing」）、
  Generated Sources 根、VCS 锁定、操作系统只读属性。**2.5 MB 编辑上限与 Neeko 红线 4 的 2 MB IPC 界是同一量级。**

### 2.6 无源码 jar 的反编译（IntelliJ 一手，GoLand 共享同一平台行为）

- 内置 Java Bytecode Decompiler（Fernflower），默认开启；打开 `.class` 即显示反编译源码，
  **不生成 `.java` 文件**，编辑器顶部有「正在读反编译文件」的通知条；反编译代码里也可下断点调试。
- 首次打开弹 JetBrains Decompiler 条款对话框，Accept 后不再问（关插件可使其重现）。
- 优先级链（对 Neeko 的启示）：附带源码 → 反编译 → 字节码反汇编 stub，见 §3.3 的 jdt.ls 实现。

---
## 3. 三语言：源码在哪、以什么形态被 LSP 给出

形态分三类：**真实文件**（普通路径，可直接读）、**归档成员**（zip/jar 内条目，需解压读）、
**虚拟 URI**（无文件系统实体，靠服务器/内容提供者现算文本）。本机量级为 2026-12-17 本机实测。

### 3.1 Go（gopls）

来源：[go.dev/gopls](https://go.dev/gopls)、`go help environment`、[GoLand GOROOT 页](https://www.jetbrains.com/help/go/configuring-goroot-and-gopath.html.md)。

| 位置 | 形态 | 探测方式 | 量级（本机） |
| --- | --- | --- | --- |
| `$GOROOT/src/` stdlib | 真实文件树（76 个顶层条目，含 `fmt/`、`net/http/`…） | 所属环境执行 `go env GOROOT`；备选 `$GOROOT/bin/go` 所在目录的父级 | ~150 MB |
| `$GOMODCACHE/`（默认 `$GOPATH/pkg/mod`）模块缓存 | 真实文件树：`<module>@<version>/`，大写字母按 `!` 转义（如 `github.com/!azure`、`!burnt!sushi`）；旁有 `cache/download/` 的 ziphash 等元数据 | `go env GOMODCACHE`；项目实际依赖集以 `go list -m all` 为准，无需扫全树 | 本机 4.9 GB（全机累积，非单项目） |
| `<project>/vendor/` | 真实文件树（`go mod vendor` 的整树复制） | 项目根存在 `vendor/modules.txt` 且构建带 `-mod=vendor` | 随项目 |

- gopls 向客户端返回的 Location 是指向上列真实路径的 `file://` URI ——
  stdlib 与模块缓存源码在 gopls 里都是普通 package 源码，不区分「外部」[此条无一手成文，属推断，
  需在 Neeko 集成时抓一次真实响应验证，见 §5 未决项]。
- 因此 VS Code 能打开、JetBrains 能索引 Go sdk 与缓存，靠的是路径可达 + 是否纳入索引范围的开关（§2.2）。

### 3.2 Rust（rust-analyzer）

来源：[rust-analyzer Book: Configuration](https://rust-analyzer.github.io/book/configuration.html)、
[Features](https://rust-analyzer.github.io/book/features.html)；`rustc --print sysroot` 本机实测。

- **sysroot 源码**：`rust-analyzer.cargo.sysroot` 默认 `"discover"`（自动跑 `rustc --print sysroot`），
  设空则不加载 sysroot；源码路径 `rust-analyzer.cargo.sysrootSrc` 默认
  `{sysroot}/lib/rustlib/src/rust/library`。该目录需 `rustup component add rust-src` ——
  **没装 rust-src 组件就没有 std 源码可开**（本机已装，`library/` ~77 MB，含 `alloc`/`core`/`std` 等 crate 源码）。
- **crates.io 依赖**：`$CARGO_HOME/registry/src/index.crates.io-<hash>/<crate>-<version>/`（本机 registry 共 ~2.0 GB），真实文件。
- **git 依赖**：`$CARGO_HOME/git/checkouts/<repo>-<hash>/<short-rev>/`，真实文件。
- rust-analyzer 的 crate 图里 sysroot crate、registry 依赖、工作区 crate 是三类不同 origin，
  其 View Crate Graph 明确「Only workspace crates are included, no crates.io dependencies or sysroot crates」
  —— **origin 分类在服务器侧已存在，客户端可按路径前缀或 URI 复现此分类**。
- Go to Definition 对三类 origin 一律返回 `file://` 真实路径[推断，同 §3.1]。

### 3.3 Java（eclipse.jdt.ls）—— 唯一大量使用虚拟 URI 的栈

来源：[eclipse.jdt.ls README](https://github.com/eclipse-jdtls/eclipse.jdt.ls)（声明 Automatic source resolution for classes in jars with maven coordinates）、
[vscode-java README 设置项](https://github.com/redhat-developer/vscode-java)、jdt.ls 源码 `JDTUtils.java`/`ContentProviderManager.java`（2026-12 拉取核实）、本机 JDK 实测。

| 位置 | 形态 | 探测方式 |
| --- | --- | --- |
| `$JAVA_HOME/lib/src.zip` JDK 源码 | **归档**：条目如 `java.base/java/lang/...java`（含模块前缀）。本机 OpenJDK 21 实测存在 | 找 JDK home 下 `lib/src.zip` |
| `~/.m2/repository/<g>/<a>/<v>/<a>-<v>-sources.jar` | **归档**：附带源码 jar，与二进制 jar 并列（本机检出 14 个 `*-sources.jar`，`.m2` 共 1.3 GB） | Maven 坐标定位；vscode-java 的 `java.maven.downloadSources` 控制是否下载 |
| 依赖 jar 本身（`~/.m2` / Gradle 缓存[推断，本机无 Gradle 缓存可核]） | **归档**（.class） | 构建工具类路径 / jdt.ls 的 classpath |

- **虚拟 scheme `jdt://`**（源码核实，非推断）：`JDT_SCHEME = "jdt"`，
  类文件的 URI 形如 `jdt://contents/<jarName>/<package>/<fileName>?<handleIdentifier>[&element=<name>]`——
  authority 恒为 `contents`，查询串是 Eclipse JDT 的句柄标识符（元素句柄），**不是文件路径，客户端不可按路径打开**。
- 内容由 `ContentProviderManager` 按优先级链现算：`SourceContentProvider`（取已附加源码的 buffer，
  无则触发 `discoverSource` 去找/下源码）→ 第三方反编译器扩展点（vscode-java 有独立的
  `vscode-java-decompiler` 扩展，`java.contentProvider.preferred` 选默认）→
  `DisassemblerContentProvider` 兜底（纯字节码反汇编 stub，方法体不可用，文件头注明）。
- 相关开关：`java.references.includeDecompiledSources`（默认 true，反编译源码参与 Find References）、
  `java.editor.reloadChangedSources`（源码 jar 变更后热重载打开中的类文件）。
- 对 Neeko：Java 栈的「Goto Definition」返回的可能不是 `file://` 而是 `jdt://...`，
  客户端必须实现虚拟文档通道（向 LSP 要文本、只读展示、标注来源），
  绝不能拿它去文件系统 open。**这是三语言里唯一需要客户端扩展的形态。**

### 3.4 形态速查（给设计用）

| 语言 | stdlib/SDK | 依赖缓存 | Goto 返回 |
| --- | --- | --- | --- |
| Go | 真实文件（$GOROOT/src） | 真实文件（pkg/mod、vendor） | `file://`[推断] |
| Rust | 真实文件（sysroot library，需 rust-src 组件） | 真实文件（registry/src、git/checkouts） | `file://`[推断] |
| Java | **归档**（lib/src.zip） | **归档**（-sources.jar）+ jar 本体 | **`jdt://` 虚拟**（源码 → 反编译 → 反汇编三级） |

---

## 4. 对 Neeko（Tauri 桌面编辑器，Local/WSL/SSH 三环境）的可迁移原则

### 4.1 采用 JetBrains 的分类法，不采用 VS Code 的「多根冒充」

定义四类**外部根（ExternalRoot）**，每类行为不同：

| 类别 | 例子 | 默认可达性 | 默认可编辑 |
| --- | --- | --- | --- |
| `SdkStdlib` | GOROOT/src、rust sysroot library、JDK src.zip | Goto/定义直达 | 只读（Indexed 可选） |
| `DependencyCache` | GOMODCACHE/pkg/mod、cargo registry、~/.m2 | Goto 直达；搜索/符号默认不含 | 只读 |
| `Archive` | src.zip 条目、-sources.jar 条目、jar 本体 | 经归档成员读 / 虚拟通道 | 只读 |
| `UserAddedRoot` | 用户手动加的任意目录（VS Code 多根的等价物） | 进树、可搜、可 Quick Open | 可编辑（仍受逐级授权，见 §4.3） |

VS Code 没有前三类的区分、靠多根硬凑，代价是 stdlib 会污染 Explorer 与搜索噪音；
JetBrains 的 SDK/Library/Scope 三分法直接对应上表，Neeko 照搬其语义即可。

### 4.2 根的注册表必须按环境分片，探测在目标环境执行

- 键 = `(environmentId, kind, canonicalPath)`；Local / WSL 发行版 / SSH 主机各一份注册表。
  同一路径字符串在不同环境是不同的根（GoLand 2026.3.2 的同环境强制即此理）。
- 探测用项目既有执行接口在目标环境跑探针（对应红线 1：走 `core::exec`/`common::executor`，不直用 `std::process::Command`）：
  - Go：`go env GOROOT GOMODCACHE GOPATH` → 拼 `$GOROOT/src`、模块缓存根；项目依赖集用 `go list -m all` 限定（勿扫全 pkg/mod）。
  - Rust：`rustc --print sysroot` → `{sysroot}/lib/rustlib/src/rust/library`，并检查该目录存在（缺失 = 未装 `rust-src`，UI 给出「加组件」提示而非静默无跳转）；`$CARGO_HOME/registry/src`、`git/checkouts`。
  - Java：找 JDK home → `lib/src.zip`；`$M2_REPO`（默认 `~/.m2/repository`）的 `-sources.jar`。
- WSL 下注意路径形态：项目在 WSL 内时探针结果是 Linux 路径（`/home/...`、`/usr/local/go`），
  不要翻译成 `/mnt/c/...`；反之 Local 项目打开了 WSL 的根要显式标环境（学 VS Code 的 authority，不要把双路径混存）。

### 4.3 打开外部文件：编辑器不设限，写入设逐级门

- **打开**（读）：LSP 返回的 Location 一律可打开——`file://` 直接读；非 `file://`（如 `jdt://`）走虚拟文档通道取文本。
  工作区成员资格不参与打开判定（VS Code 模型）。按最长前缀命中外部根注册表 → 给标签标 origin 角标
  （stdlib/依赖/归档/反编译），颜色/徽标学 JetBrains 的 Scope file colors。
- **写入**（编辑保存）：stdlib/依赖/归档默认只读。用户想改时给 Non-Project Protection 三级授权：
  本文件 / 本目录 / 该类全部外部根（或把目录提升为 UserAddedRoot）。提升动作要持久化并可撤销。
  这一步同时是安全门：恶意工作区可让 LSP 返回任意绝对路径（`/etc/passwd`、`~/.ssh/id_rsa`），
  读的门 = 注册表命中 + 扩展名白名单 + 大小上限（建议 ≤2 MB，与红线 4 的 IPC 上限对齐）；
  未命中的绝对路径默认拒绝或弹窗确认，绝不凭 LSP 回包直接开文件。
- 路径消费前 canonicalize（红线 8）；同文件判定走 FileRef（红线 12），不自造字符串归一。
  Tauri capabilities 禁 allow-all（红线 8），外部读走自有命令 + 注册表校验，不给前端放行任意路径读。
- Goto 结果排序：项目文件在前、外部在后（GoLand 的一手原则），多目标时尤其重要（接口实现常跨 stdlib）。

### 4.4 索引与搜索：默认不含外部，显式 Scope 才含（懒索引）

- **文件树**：只显示 Workspace 根 + UserAddedRoot（VS Code Explorer 模型）。
- **Quick Open**：索引 = Workspace + UserAddedRoot；stdlib/依赖文件靠 Goto/最近打开进入 Open Editors 区，
  不进 Quick Open 索引。外部根的**文件清单懒加载**：用户在树里展开某个外部根/某个模块目录时才列目录，
  不预扫。
- **全局文本搜索**：默认 Workspace + UserAddedRoot，排除规则仿 `search.exclude`（含 `!` 例外）；
  搜索 UI 提供 Scope 下拉：`工作区` / `工作区+库` / `全部外部`（学 JetBrains 的 Project and Libraries）。
  只有用户显式选含外部的作用域才 grep GOROOT/pkg/mod——pkg/mod 全量 4.9 GB 的仓库级 grep 本机可达秒级到分钟级，
  且 SSH 环境下纯属烧带宽；SSH/WSL 下外部搜索优先用 LSP 的 references/workspace-symbol 而非文件系统 walk。
- **符号索引**：GoLand「Index entire GOPATH」开关的等价物 —— 每类外部根一个「参与索引」开关，
  默认：SdkStdlib 开（$/GOROOT/src 才 76 顶层、150 MB，量级可控），DependencyCache 关
  （只索引当前项目 `go list -m all` / cargo metadata 命中的模块子集，属懒索引的关键收敛点），
  Archive 按需（只索引被 Goto 命中的 sources.jar 条目清单）。
- Shared Indexes 思路：按 `(environmentId, toolchain 版本, 根路径)` 给 stdlib 建一次索引缓存，
  工具链版本变化才失效；不要监听外部根的文件变化（watch 只挂 Workspace + UserAddedRoot），
  外部根变更在下一次 Goto/打开时自然发现即可。
- 符号链接：ripgrep 式搜索默认 `followSymlinks=false`（VS Code 的排障结论），
  pkg/mod 里版本目录互为近似重复，搜索结果应按 module@version 分组折叠。

### 4.5 虚拟与归档内容的客户端契约

- URI scheme 分发：`file` → 文件系统；`jdt` 及其它非 file → 向所属 LSP 进程请求文本
  （具体协议需 spike：vscode-java 走扩展侧 ContentProvider，Neeko 需验证 jdt.ls 是否提供通用取文本方式，
  见 §5）；取不到文本时降级为「源文件在 X.jar 中、无附加源码」的明确提示，不要静默空白。
- 归档成员（src.zip / -sources.jar）：按 zip 条目读，不解压落盘；条目标识 = `(archivePath, entryName)`，
  同文件判定（FileRef）要能表达归档成员身份；缓存可按 `(archivePath, entry)` 存，archive mtime 变化即失效，
  呼应 `java.editor.reloadChangedSources`。
- 反编译文本标 provenance（源码附加/反编译/反汇编 stub），且恒只读——与红线 14（能力声明与实现一致）同理：
  声明「已支持打开 .class」的 diff 里必须同时给出内容通道。

### 4.6 与本仓现行机制的接点（只记事实，不扩设计）

- 前端 LSP Location 已有唯一解析层 `src/features/lsp/utils/location.ts`（Location/LocationLink 双形态归一，
  优先 `targetSelectionRange`）—— 外部跳转的 URI 分类应加在这一层的消费侧，而不是各 hook 各自判。
- 同文件身份已有 `src/shared/utils/fileRef.ts`（红线 12）；外部根匹配应对 FileRef 做前缀/成员判定。
- 敏感路径与红线 4/5/8 的既有边界（2 MB IPC 上限、Event 名常量、canonicalize、capabilities 不 allow-all）
  直接复用，不要为外部打开另开后门。

---

## 5. 未决项（需要 spike 或后续调研，本文件不冒充结论）

1. gopls / rust-analyzer 对 stdlib 与依赖的 Goto/References 是否恒返回 `file://` 真实路径，
   有无环境下返回自定义 scheme —— 需在 Neeko 集成时抓真实响应（本调研标[推断]处）。
2. jdt.ls 的 `jdt://` 文本在非 VS Code 客户端如何取（标准 LSP 的范围外，
   vscode-java 靠扩展注册 ContentProvider）—— Neeko 实现 Java 外部导航前必须先 spike。
3. VS Code「打开任意外部文件可直接编辑、无保护弹窗」与「Quick Open 仅工作区」两条为[推断]，
   未找到官方成文；若产品要对齐 VS Code 手感需实测 1.5 版行为。
4. Gradle 依赖缓存位置（`~/.gradle/caches/modules-2`）本机无样本，未核实；
   实现 Java Maven 之外的支持时补调研。
5. SSH 环境下 pkg/mod 的符号搜索延迟（LSP references vs 文件 walk 的取舍点）需在真机 SSH 项目上测。

## 6. 来源索引

VS Code：
- https://code.visualstudio.com/docs/editing/workspaces/workspaces
- https://code.visualstudio.com/docs/editing/workspaces/multi-root-workspaces.md
- https://code.visualstudio.com/docs/editing/codebasics.md （Search across files / Advanced search options）
- https://code.visualstudio.com/docs/editing/getting-started/userinterface.md
- https://code.visualstudio.com/docs/editing/workspaces/workspace-trust
- https://code.visualstudio.com/docs/remote/remote-overview
- https://code.visualstudio.com/docs/remote/wsl
- https://code.visualstudio.com/docs/remote/ssh

JetBrains（GoLand 2026.3 / IntelliJ 2026.3，.md 直达版）：
- https://www.jetbrains.com/help/go/configuring-goroot-and-gopath.html.md
- https://www.jetbrains.com/help/go/configuring-build-constraints-and-vendoring.html.md
- https://www.jetbrains.com/help/go/navigating-through-the-source-code.html.md
- https://www.jetbrains.com/help/go/configuring-content-roots.html.md
- https://www.jetbrains.com/help/go/configuring-scopes-and-file-colors.html.md
- https://www.jetbrains.com/help/go/read-only-files.html.md
- https://www.jetbrains.com/help/go/non-project-files-access-dialog.html.md
- https://www.jetbrains.com/help/go/shared-indexes.html.md
- https://www.jetbrains.com/help/idea/library.html.md
- https://www.jetbrains.com/help/idea/sdk.html.md
- https://www.jetbrains.com/help/idea/decompiler.html.md
- https://www.jetbrains.com/help/idea/searching-everywhere.html.md
- https://www.jetbrains.com/help/idea/find-highlight-usages.html.md
- https://www.jetbrains.com/help/idea/finding-and-replacing-text-in-project.html.md

语言服务器：
- https://go.dev/gopls ；`go help environment`（GOROOT/GOMODCACHE/GOPATH 条目）
- https://rust-analyzer.github.io/book/configuration.html （cargo.sysroot / cargo.sysrootSrc）
- https://rust-analyzer.github.io/book/features.html （crate graph 的 origin 区分）
- https://github.com/eclipse-jdtls/eclipse.jdt.ls （README: automatic source resolution）
- eclipse.jdt.ls 源码 `JDTUtils.java`（`JDT_SCHEME="jdt"`、contents authority、handleIdentifier 查询串）、
  `ContentProviderManager.java`、`SourceContentProvider.java`、`DisassemblerContentProvider.java`
- https://github.com/redhat-developer/vscode-java （README 设置表：
  `java.maven.downloadSources`、`java.contentProvider.preferred`、
  `java.references.includeDecompiledSources`、`java.editor.reloadChangedSources`）

本机实测（2026-12-17，仅作量级）：GOROOT/src ~150 MB/76 顶层、GOMODCACHE 4.9 GB、
rust sysroot library ~77 MB（rust-src 已装）、cargo registry ~2.0 GB、~/.m2 1.3 GB/14 个 -sources.jar、
JDK 21 的 lib/src.zip 存在且条目如 `java.base/...`。
