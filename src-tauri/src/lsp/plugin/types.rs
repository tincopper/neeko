//! Core plugin types and user-facing settings (no language table).

use serde::{Deserialize, Serialize};

/// When to spawn a language server process.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub enum LspAutoStart {
    /// Spawn only when a matching file is opened (default).
    #[default]
    OnFirstFile,
    /// Spawn when the project becomes active (if detected as primary / marker hit).
    OnProjectSelect,
    /// Never auto-spawn; user must start manually.
    Manual,
}

impl LspAutoStart {
    /// Parse an auto-start policy string.
    #[must_use]
    pub fn parse(s: &str) -> Self {
        match s {
            "onProjectSelect" | "on_project_select" => Self::OnProjectSelect,
            "manual" => Self::Manual,
            _ => Self::OnFirstFile,
        }
    }

    /// Get the string representation of the auto-start policy.
    #[allow(clippy::must_use_candidate)]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::OnFirstFile => "onFirstFile",
            Self::OnProjectSelect => "onProjectSelect",
            Self::Manual => "manual",
        }
    }
}

/// 一条安装命令的形态。
///
/// 取代此前的裸 argv 表示（`&'static [&'static str]`）：那种表示下「工具名」只能
/// 靠 `argv[0]` 猜、`sh -c <脚本>` 只能靠「首个元素恰好是 sh」的形状巧合被当作
/// 可探测的工具，也无法表达 URL / 解压等非 argv 形态的安装法。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum InstallOp {
    /// 直接执行 `tool args…`；可用性判据 = `tool` 能否在目标环境解析。
    Exec {
        /// 可执行文件名（同时是可用性探测目标）。
        tool: &'static str,
        /// 传给 `tool` 的参数。
        args: &'static [&'static str],
    },
    /// 经 POSIX shell 执行脚本体；可用性判据 = `shell` 能否解析。
    /// 脚本自带 curl/tar 等依赖，不依赖环境 PATH 里的 npm/brew。
    Script {
        /// shell 可执行文件名（可用性探测目标，通常 `sh`）。
        shell: &'static str,
        /// 脚本正文（`[stage] <描述>` 行上报进度，见 `ProgressHint`）。
        body: &'static str,
    },
}

impl InstallOp {
    /// `tool args…` 形态。
    #[must_use]
    pub const fn exec(tool: &'static str, args: &'static [&'static str]) -> Self {
        Self::Exec { tool, args }
    }

    /// POSIX shell 脚本形态（探测 `sh`）。
    #[must_use]
    pub const fn script(body: &'static str) -> Self {
        Self::Script { shell: "sh", body }
    }

    /// 可用性探测目标（可执行文件名）。
    #[must_use]
    pub const fn probe_tool(self) -> &'static str {
        match self {
            Self::Exec { tool, .. } => tool,
            Self::Script { shell, .. } => shell,
        }
    }

    /// 错误信息里的人类可读标识。
    #[must_use]
    pub const fn describe(self) -> &'static str {
        match self {
            Self::Exec { tool, .. } => tool,
            Self::Script { .. } => "download script",
        }
    }

    /// 展开为 `(program, args)`（Script → `shell -c body`）。
    #[must_use]
    pub fn command(self) -> (&'static str, Vec<&'static str>) {
        match self {
            Self::Exec { tool, args } => (tool, args.to_vec()),
            Self::Script { shell, body } => (shell, vec!["-c", body]),
        }
    }
}

/// Installation recipe for an LSP server (typically built-in).
#[derive(Debug, Clone)]
pub struct LspInstallMethod {
    /// Human-readable prerequisite description (e.g. "Node.js >= 18").
    pub prerequisite: &'static str,
    /// 首选安装操作。
    pub primary: InstallOp,
    /// 回退链：首选工具不可解析或安装失败时按序尝试。
    /// 例：fnm/nvm 只管 shell-init PATH 时 npm 不可达 → brew / 官方下载兜底。
    pub fallbacks: &'static [InstallOp],
}

impl LspInstallMethod {
    /// Preferred-only recipe (empty fallback chain) —— 绝大多数插件的形态，
    /// 免去每个 builtin 手写空回退。
    #[must_use]
    pub const fn new(prerequisite: &'static str, primary: InstallOp) -> Self {
        Self {
            prerequisite,
            primary,
            fallbacks: &[],
        }
    }

    /// 附加有序回退链（首选方法之后依次尝试）。
    #[must_use]
    pub const fn with_fallbacks(mut self, fallbacks: &'static [InstallOp]) -> Self {
        self.fallbacks = fallbacks;
        self
    }
}

/// 服务器特有的会话调优（builtin 自带；通用插件用 `Default`）。
///
/// 收编此前散在两处的 jdtls 特判 —— `version_probe` bool 与 session 层的
/// `language_id == "java"`。两种知识都挂到插件自身，session 层只读数据、不再按
/// 语言名分支：第二个 Java 系服务器只需声明同一 tuning，无需改 session。
#[derive(Debug, Clone, Copy)]
pub struct LspServerTuning {
    /// 创建会话前是否探测版本元数据。
    ///
    /// 某些服务器的版本探测会启动重量级运行时（如 jdtls 的完整 OSGi JVM），
    /// 且并发探测会在 workspace 锁上互挂 → 这类服务器声明 `false`（版本降级为
    /// unknown），避免探测阻塞会话创建。
    pub version_probe: bool,
    /// 版本探测用的可执行文件（`None` = 服务器自身 `server_command[0]`）。
    ///
    /// 需要探测**可执行文件以外的对象**时必须可声明：gopls 不支持 GNU 风格的
    /// `--version`（会报 `flag provided but not defined: -version` 并打一条 warn），
    /// 而它的行为由 Go 工具链版本约束 —— 故 gopls 声明探测 `go version`。
    pub version_probe_binary: Option<&'static str>,
    /// 版本探测的参数（默认 `["--version"]`；gopls 声明子命令 `["version"]`）。
    pub version_probe_args: &'static [&'static str],
    /// 是否从项目环境 PATH 的 `java` 解析并注入 `JAVA_HOME`
    /// （对齐 VSCode `java.jdt.ls.java.home` 的 "Tooling JDK" 语义：服务器启动器
    /// 默认可能取最新版 JDK，超出其支持范围会导致 JDK 源码映射失效）。
    pub java_home_from_path: bool,
    /// 发出 `exit` 后等待服务器**自行退出**的宽限（毫秒）。
    ///
    /// 为什么必须可声明：`exit` 之后的收尾是服务器自己的活（Eclipse 在这一段
    /// checkpoint 整棵资源树），SIGKILL 会把它截断到半写状态 —— 下次启动就在
    /// `SaveManager.restore()` 抛异常并直接 `Application error` 退出。
    /// 一般服务器立即退，2s 足够吞掉包装器收尾；重量级（JVM / Eclipse）声明更大值。
    pub shutdown_grace_ms: u32,
}

impl Default for LspServerTuning {
    /// 通用默认：探测 `<server> --version`、不注入 `JAVA_HOME`、退出宽限 2s。
    fn default() -> Self {
        Self {
            version_probe: true,
            version_probe_binary: None,
            version_probe_args: DEFAULT_VERSION_PROBE_ARGS,
            java_home_from_path: false,
            shutdown_grace_ms: DEFAULT_SHUTDOWN_GRACE_MS,
        }
    }
}

/// 版本探测的通用默认参数：绝大多数服务器（rust-analyzer / pyright / tsserver …）
/// 都接受 GNU 风格的 `--version`。不接受者用自己的插件数据覆盖（如 gopls）。
pub const DEFAULT_VERSION_PROBE_ARGS: &[&str] = &["--version"];

/// 未声明宽限的服务器走这个值：一般 LSP 服务器收到 `exit` 即退，2s 足够覆盖
/// 包装器（`sh` / `node` / `python` 启动器）的收尾。
pub const DEFAULT_SHUTDOWN_GRACE_MS: u32 = 2_000;

/// 会话根的解析范围。
///
/// 第一性原理：**是否按文档定根、按哪些 marker 定根**是"语言服务器怎么找自己的
/// 工程"的特性，不是会话编排的知识。放进插件数据后，`session::root` 才能保持语言
/// 无关（新增语言只加数据、不改代码 —— 与 `tuning` 同构）。
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub enum RootScope {
    /// 会话根 = 项目根（默认）。服务器按自己的 markers 找工程。
    #[default]
    ProjectScoped,
    /// 会话根 = 从打开文档向上找到的、含任一 `markers` 的**最近**目录（VS Code 语义）。
    ///
    /// 自带 markers 而**不复用** `root_markers`：后者回答"这个项目用什么语言"
    /// （`typescript` 插件只认 `tsconfig.json`），这里回答"TS/JS 工程根在哪" ——
    /// `typescript-language-server` 需要含 `package.json` 的目录才能解析到
    /// `node_modules/typescript`。复用会让没有 tsconfig 的子包被误判回项目根。
    DocumentScoped {
        /// 向上寻找的工程根 marker（任一存在即认定为根）。
        markers: Vec<String>,
    },
}

impl RootScope {
    /// 便捷构造：`DocumentScoped` 自带 markers。
    #[must_use]
    pub fn document_scoped(markers: &[&str]) -> Self {
        Self::DocumentScoped {
            markers: markers.iter().map(|m| (*m).to_string()).collect(),
        }
    }

    /// 文档定根时要向上寻找的 marker；`None` = 始终使用项目根。
    #[must_use]
    pub fn walk_markers(&self) -> Option<&[String]> {
        match self {
            Self::ProjectScoped => None,
            Self::DocumentScoped { markers } => Some(markers),
        }
    }
}

/// 实现 → 接口/trait 的**反向定位策略**（红线 15：语言差异落在插件数据）。
///
/// 为什么需要按语言区分：反向 `textDocument/implementation` 不是双向能力 ——
/// gopls 从实现方法能回到接口方法，而 rust-analyzer 实测**返回自身**（不过滤就是
/// 假功能）。Rust 的可行路径是「`impl X for Y` 头部的 trait 名 + `definition`」。
/// 两者形状不同，写成前端 `languageId === 'rust'` 分支会让第二个同形态服务器必须
/// 改前端代码；声明为插件字段后，新增语言只加数据。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub enum ImplementationReverse {
    /// 不提供反向入口（不显示一个点了没反应的按钮）。
    #[default]
    None,
    /// 反向 `textDocument/implementation`（gopls 双向可用）。
    Implementation,
    /// `impl X for Y` 头部的 trait 名 + `textDocument/definition`（rust-analyzer）。
    ImplHeader,
}

/// 外部根的分类（子任务 1：注册表 DTO 的 `kind`，serde camelCase 与前端镜像）。
///
/// 新增分类只加 variant、不预留占位（开闭原则）：消费侧 `match` 会被编译器强制处理。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ExternalRootKind {
    /// 语言 SDK / 标准库根（如 GOROOT/src、rust sysroot library）。
    SdkStdlib,
    /// 依赖缓存根（如 Go module cache、Cargo registry、Maven 本地仓库）。
    DependencyCache,
    /// 归档文件根（如 JDK `lib/src.zip`）：路径指向**文件**而非目录。
    Archive,
}

/// 归档条目落盘请求（`ArchiveMaterializer` 的入参）。
///
/// 归档成员在文件系统里不存在，必须有真实文件才能被编辑器打开；**落到哪**是
/// 「该语言的源码缓存布局」这一语言知识，因此由插件声明实现（红线 15）。
#[derive(Debug, Clone, Copy)]
pub struct ArchiveMaterializeRequest<'a> {
    /// 归档文件绝对路径（如 `<JDK>/lib/src.zip`、`foo-1.0-sources.jar`）。
    pub archive: &'a std::path::Path,
    /// 归档内条目相对路径（`/` 分隔，已通过语法校验，如
    /// `java.base/java/lang/String.java`）。
    pub entry: &'a str,
    /// 缓存根（`~/.neeko/<插件声明的子目录>`）。
    pub cache_root: &'a std::path::Path,
}

/// 归档条目落盘实现（函数指针：无捕获、`Send + Sync`）。
///
/// 契约：返回**真实文件绝对路径**；该路径必须落在插件既有缓存布局内 ——
/// 这样「文件树里点开」与「定义跳转打开」得到同一文件身份（不会分裂成两个 tab）。
/// 已存在直接复用（幂等），失败返回可读原因。
pub type ArchiveMaterializer =
    fn(&ArchiveMaterializeRequest<'_>) -> Result<std::path::PathBuf, String>;

/// 源码下载请求（`SourceDownloader` 的入参）。
///
/// 「这个二进制归档的源码在哪能下」是生态知识（Maven 坐标 / NuGet / 其他），因此由
/// 插件声明实现（红线 15）；通用层只负责 HTTP 取回、摘要校验与原子落盘。
#[derive(Clone)]
pub struct SourceDownloadRequest {
    /// 二进制归档的绝对路径（如 `~/.m2/.../demo-1.0.jar`）。
    pub binary_archive: std::path::PathBuf,
    /// 目标环境（Local / WSL / SSH）—— 下载落在**目标环境**，不在宿主。
    pub target: crate::common::executor::factory::ExecTarget,
    /// 项目路径（部分生态需要按项目解析版本）。
    pub project_path: String,
}

/// 源码下载实现（函数指针：无捕获、`Send + Sync`）。
///
/// 契约：成功时返回**源码归档的目标路径**（通常与二进制归档同目录的
/// `<stem>-sources.jar`），且该文件已就位；失败返回可读原因（含可操作提示）。
/// 实现必须幂等：目标已存在直接返回成功（重复点击不该重下）。
pub type SourceDownloader = fn(&SourceDownloadRequest) -> Result<std::path::PathBuf, String>;

/// 一条外部根探针的操作形态（`Exec` / `Script` / `EnvOrHome` / `JavaHome`）。
///
/// `JavaHome` 臂不走命令执行：它复用 `process::resolve_java_home` 的既有**环境分片
/// 缓存**（按 `ExecTarget::cache_key` 键控），同一环境只探测一次，不另起缓存。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ExternalRootProbeOp {
    /// 直接执行 `tool args…`（如 `go env GOROOT`、`cargo metadata …`）。
    Exec {
        /// 可执行文件名。
        tool: &'static str,
        /// 传给 `tool` 的参数。
        args: &'static [&'static str],
    },
    /// 经目标环境的 shell 执行 **POSIX sh** 脚本体。
    ///
    /// shell 选择由 executor 决定（红线 2：业务层禁止拼 `sh -c`），因此脚本体必须写成
    /// POSIX 语法：WSL/SSH 跑在远端 `sh`；Local 取宿主平台的 shell，无 POSIX shell 的
    /// 平台（Windows `cmd /C`）上 runner **直接跳过** —— 硬跑只会把 `${X:-…}` 原样打印成
    /// 字面量，得到一个垃圾候选路径。「环境变量优先、否则主目录下相对路径」这类根位置
    /// 用 [`ExternalRootProbeOp::EnvOrHome`]，它不依赖 shell 方言。
    Script {
        /// 脚本体。
        body: &'static str,
    },
    /// 「环境变量优先，否则用户主目录下的相对路径」—— 纯数据，不依赖 shell 方言。
    ///
    /// 为什么需要它（2026-12-19）：Java / Rust 的仓库根曾各写一条 `echo "${X:-$HOME/x}"`
    /// 脚本，在 Windows 本地由 `cmd /C` 执行时输出的是字面量 ⇒ 候选是垃圾串、根静默
    /// 消失。根位置的**知识**只有「变量名 + 主目录下的相对路径」两项，写成数据后
    /// Local 直接读宿主环境与主目录（不经 shell），WSL/SSH 由 runner 生成 POSIX 脚本在
    /// 远端求值。
    EnvOrHome {
        /// 优先的环境变量名（如 `CARGO_HOME`、`MAVEN_REPO`）；设置且非空白即直接用它的值。
        env: &'static str,
        /// 未设置时用户主目录下的相对路径（`/` 分隔，如 `.cargo`）。
        home_fallback: &'static str,
    },
    /// 解析目标环境 PATH `java` 对应的 JDK home（见类型头注释）。
    JavaHome,
}

/// 探针输出的默认行解析器：逐行取、裁剪空白、丢空行。
///
/// 需要结构化解析的探针（如 `cargo metadata` 的 JSON）在各自 builtins 模块提供
/// 函数指针覆盖本默认——语言知识留在插件文件，通用 runner 只调函数指针（红线 15）。
#[must_use]
pub fn parse_lines(output: &str) -> Vec<String> {
    output
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty())
        .map(ToString::to_string)
        .collect()
}

/// 一条外部根探针（或依赖条目探针）的声明数据。
///
/// 根探针与条目探针共用同一形态：条目探针的 `kind` 固定 `DependencyCache`、
/// `label` 不用（由路径末段推导，见 `external_roots::entry_to_root`）、
/// `path_suffix` 通常为空。
/// 注：不派生 `PartialEq`（`parse` 是函数指针，比较无意义且触发 clippy
/// `unpredictable_function_pointer_comparisons`）；测试逐字段断言。
#[derive(Debug, Clone, Copy)]
pub struct ExternalRootProbe {
    /// 操作形态（Exec / Script / JavaHome）。
    pub op: ExternalRootProbeOp,
    /// 命中时注册的根分类。
    pub kind: ExternalRootKind,
    /// 展示名（来自探针声明，如 "GOROOT"、"rust stdlib"）。
    pub label: &'static str,
    /// 探针输出路径要拼的后缀（如 GOROOT 输出拼 `/src`）；空 = 原样。
    pub path_suffix: &'static str,
    /// 路径不存在时的可操作提示；`Some` 时以 `available=false` 注册该根，
    /// `None` 时缺失候选直接丢弃、不注册。
    pub missing_hint: Option<&'static str>,
    /// 输出行解析器（函数指针，默认 [`parse_lines`]）。
    pub parse: fn(&str) -> Vec<String>,
    /// 可选的**版本探针**：拿到的版本串拼进展示名（`JDK 21.0.2`、`Go 1.22.3`）。
    ///
    /// 为什么要它：固定文案（`JDK Sources`）对用户零信息量 —— IDEA 展示的是 SDK 名称
    /// 与版本，用户能一眼看出「这个项目用的是哪个 JDK」。版本是**语言知识**（用哪条
    /// 命令问），因此由插件声明（红线 15）；通用 runner 只负责执行与拼接。
    pub version_probe: Option<(VersionProbe, VersionParser)>,
}

/// 版本串解析器：从命令输出里取版本（`None` = 解析不出，回退静态 label）。
pub type VersionParser = fn(&str) -> Option<String>;

/// 版本探针：取版本串（取不到就回退静态 label）。
///
/// 三种形态：
/// - `Exec`：问工具自己（`go version` / `rustc --version`）；
/// - `Script`：经目标环境 shell 执行脚本体（`cat <file>`），**需要自己猜路径**；
/// - `FileUnderRoot`：读**本探针已解析出的根路径**之下的文件 —— 平台无关，不靠 shell
///   猜 JDK 装在哪。
#[derive(Debug, Clone, Copy)]
pub enum VersionProbe {
    /// 直接执行 `tool args…`。
    Exec {
        /// 可执行文件名。
        tool: &'static str,
        /// 参数。
        args: &'static [&'static str],
    },
    /// 经目标环境 shell 执行脚本体（shell 选择由 executor 决定，红线 2）。
    Script {
        /// 脚本体（通常 `cat <file>`）。
        body: &'static str,
    },
    /// 读「本探针根路径 + `relative`」处的文件（如 JDK 根的 `../release`）。
    ///
    /// 为什么需要它（2026-12-17 实测）：`Script` 形态靠 `$JAVA_HOME` 或
    /// `dirname $(dirname $(command -v java))` 猜 JDK 位置 —— macOS 上
    /// `/usr/bin/java` 是 stub，猜出来是 `/usr`，`/usr/release` 不存在 ⇒ 版本永远取不到。
    /// 而探针**已经**解析出了真实 JDK home（`JavaHome` op），再让它自己拼相对路径就
    /// 平台无关了：不需要 shell、不需要环境变量、WSL/SSH 同样成立。
    FileUnderRoot {
        /// 相对根路径的文件（`../release`、`RELEASE` …）。
        relative: &'static str,
    },
}

impl VersionProbe {
    /// `Exec` 形态。
    #[must_use]
    pub const fn exec(tool: &'static str, args: &'static [&'static str]) -> Self {
        Self::Exec { tool, args }
    }

    /// `Script` 形态。
    #[must_use]
    pub const fn script(body: &'static str) -> Self {
        Self::Script { body }
    }

    /// `FileUnderRoot` 形态。
    #[must_use]
    pub const fn file_under_root(relative: &'static str) -> Self {
        Self::FileUnderRoot { relative }
    }
}

impl ExternalRootProbe {
    /// `Exec` 形态（默认逐行解析）。
    #[must_use]
    pub const fn exec(
        tool: &'static str,
        args: &'static [&'static str],
        kind: ExternalRootKind,
        label: &'static str,
        path_suffix: &'static str,
        missing_hint: Option<&'static str>,
    ) -> Self {
        Self {
            op: ExternalRootProbeOp::Exec { tool, args },
            kind,
            label,
            path_suffix,
            missing_hint,
            parse: parse_lines,
            version_probe: None,
        }
    }

    /// `Exec` 形态（自定义解析器，如 cargo metadata 的 JSON 解析）。
    #[must_use]
    pub const fn exec_with_parser(
        tool: &'static str,
        args: &'static [&'static str],
        kind: ExternalRootKind,
        label: &'static str,
        path_suffix: &'static str,
        missing_hint: Option<&'static str>,
        parse: fn(&str) -> Vec<String>,
    ) -> Self {
        Self {
            op: ExternalRootProbeOp::Exec { tool, args },
            kind,
            label,
            path_suffix,
            missing_hint,
            parse,
            version_probe: None,
        }
    }

    /// `Script` 形态（默认逐行解析）。
    #[must_use]
    pub const fn script(
        body: &'static str,
        kind: ExternalRootKind,
        label: &'static str,
        path_suffix: &'static str,
        missing_hint: Option<&'static str>,
    ) -> Self {
        Self {
            op: ExternalRootProbeOp::Script { body },
            kind,
            label,
            path_suffix,
            missing_hint,
            parse: parse_lines,
            version_probe: None,
        }
    }

    /// `JavaHome` 臂（默认逐行解析；输出为空即无候选）。
    #[must_use]
    pub const fn java_home(
        kind: ExternalRootKind,
        label: &'static str,
        path_suffix: &'static str,
        missing_hint: Option<&'static str>,
    ) -> Self {
        Self {
            op: ExternalRootProbeOp::JavaHome,
            kind,
            label,
            path_suffix,
            missing_hint,
            parse: parse_lines,
            version_probe: None,
        }
    }

    /// `EnvOrHome` 形态（默认逐行解析）。
    #[must_use]
    pub const fn env_or_home(
        env: &'static str,
        home_fallback: &'static str,
        kind: ExternalRootKind,
        label: &'static str,
        path_suffix: &'static str,
        missing_hint: Option<&'static str>,
    ) -> Self {
        Self {
            op: ExternalRootProbeOp::EnvOrHome { env, home_fallback },
            kind,
            label,
            path_suffix,
            missing_hint,
            parse: parse_lines,
            version_probe: None,
        }
    }

    /// 声明版本探针 + 解析器（见 [`ExternalRootProbe::version_probe`]）。
    #[must_use]
    pub const fn with_version_probe(mut self, probe: VersionProbe, parse: VersionParser) -> Self {
        self.version_probe = Some((probe, parse));
        self
    }

    /// 覆盖行解析器（返回新值，其余字段不变）。
    #[must_use]
    pub const fn with_parse_fn(mut self, parse: fn(&str) -> Vec<String>) -> Self {
        self.parse = parse;
        self
    }
}

/// Descriptor for a language server plugin (built-in or custom).
///
/// Built-ins are produced by modules under [`super::builtins`]; customs via
/// [`LspPlugin::from_custom`]. The registry never hard-codes languages itself.
#[derive(Debug, Clone)]
pub struct LspPlugin {
    /// Language identifier (e.g. "rust", "go", "typescript").
    pub language_id: String,
    /// File extensions this server handles (e.g. ["rs"]).
    pub extensions: Vec<String>,
    /// Server binary name (e.g. "rust-analyzer").
    pub server_binary: String,
    /// Full server command vector (binary + args).
    pub server_command: Vec<String>,
    /// Optional install recipe if the server may be missing.
    pub install: Option<LspInstallMethod>,
    /// Root marker files for project profile detection (e.g. `Cargo.toml`).
    pub root_markers: Vec<String>,
    /// Lower = preferred when multiple languages are detected (primary selection).
    pub detect_priority: u32,
    /// When to auto-spawn the language server.
    pub auto_start: LspAutoStart,
    /// Whether this plugin comes from a user custom config.
    pub is_custom: bool,
    /// Optional `InitializeParams.initializationOptions` for the server.
    pub initialization_options: Option<serde_json::Value>,
    /// 运行时 `initializationOptions` 提供者（会话创建时求值，**覆盖**上面的静态值）。
    ///
    /// 用于载荷必须在会话创建那一刻才确定的服务器 —— 典型是 jdtls 的 `bundles`：
    /// 它必须指向**真实存在**的绝对路径，而该文件可能由 Neeko 在用户首次调试 Java 时
    /// 才下载。用 `fn` 指针（无捕获、`Send + Sync`）即可满足，无需闭包或多态。
    ///
    /// 说明：`bundles` 只在 jdtls `initialize` 时读取，因此"下载后重启会话"这一
    /// 缓解手段**只有**在载荷每次会话重新求值时才成立 —— 这正是本字段存在的理由。
    pub initialization_options_provider: Option<fn() -> serde_json::Value>,
    /// Optional `InitializeParams.initializationOptions.extendedClientCapabilities`
    /// (vendor-specific, e.g. jdtls `classFileContentsSupport`). `None` for
    /// all languages except those whose server gates features on it.
    pub extended_client_capabilities: Option<serde_json::Value>,
    /// Optional extra `InitializeParams.capabilities`（服务端专属客户端能力）。
    ///
    /// 与 `extended_client_capabilities` 的区别：后者喂 jdtls 的
    /// `initializationOptions.extendedClientCapabilities`（JDT 只读那里），本字段合并进
    /// **`capabilities` 顶层** —— rust-analyzer 的 `experimental.runnables` 只有客户端在
    /// `capabilities.experimental.runnables.kinds` 声明之后才应答（实测 1.97.1：声明前
    /// 该方法无结果）。`None`（默认）时 initialize 载荷与既有完全一致，因此不影响
    /// gopls / jdtls / 其它语言。
    pub client_capabilities: Option<serde_json::Value>,
    /// 服务器特有的会话调优（探测策略 / 环境注入）。通用插件保持 `Default`；
    /// 仅声明与默认不同的行为，session 层据此决策而不按语言名分支。
    pub tuning: LspServerTuning,
    /// 会话根解析范围（默认 `ProjectScoped` = 项目根；自定义 LSP 行为零变化）。
    /// session 层据此决策，不按语言名分支。
    pub root_scope: RootScope,
    /// 客户端单请求超时（ms）——冷启动/首次索引远超通用预算的服务器自行声明。
    ///
    /// `None` = 走客户端通用默认。**为何放在插件数据**：这是"该服务器有多慢"的知识，
    /// 不是编辑器行为；写成前端 `languageId === 'java'` 分支会让第二个同形态服务器
    /// （任何 heavyweight JVM/索引型 LS）必须改前端代码。经 extension map 下发。
    pub request_timeout_ms: Option<u32>,
    /// 检测压制标记：这些文件**同时存在**时本插件不参与候选（更特定的同族语言接管）。
    ///
    /// 例：`javascript` 被 `tsconfig.json` 压制 —— package.json + tsconfig 说明该
    /// 工程是 TS。**不含 `jsconfig.json`**：它是 JS 工程配置，压制 javascript 是
    /// 语义错误（单测 `jsconfig_does_not_suppress_javascript` 钉住）。
    pub detect_suppressed_by: Vec<String>,
    /// 实现 → 接口/trait 的反向定位策略（见 [`ImplementationReverse`]）。
    ///
    /// `None`（默认）= 不提供反向入口。经 extension map 下发前端，消费侧按数据
    /// 分派而**不得**按语言名分支（红线 15）。
    pub implementation_reverse: ImplementationReverse,
    /// 外部根探针（子任务 1）：语言 SDK / 依赖缓存等项目外根的**声明数据**。
    ///
    /// 通用 runner 只读本字段执行探针，不认语言名（红线 15）。探针字段**不进**
    /// 前端 extension-map DTO：前端只消费解析后的根快照 DTO，不需要探针命令本身。
    pub external_root_probes: Vec<ExternalRootProbe>,
    /// 依赖条目探针（子任务 1）：输出为项目根下命中的依赖目录绝对路径列表
    /// （如 `go list -m …`、`cargo metadata`）。未声明 = 无条目（行为逐字节不变）。
    pub external_dependency_entry_probes: Vec<ExternalRootProbe>,
    /// 归档成员落盘实现（见 [`ArchiveMaterializer`]）；`None` = 不支持归档浏览。
    ///
    /// 必须是**插件数据**（红线 15）：缓存布局是「该语言把归档解到哪」的知识。
    /// 实现须复用该语言既有的源码缓存布局 —— 于是「树里点开」与「跳转打开」得到
    /// 同一文件身份（不会分裂成两个 tab）。
    pub archive_materializer: Option<ArchiveMaterializer>,
    /// 归档成员缓存的子目录（相对 `~/.neeko`），配合 [`Self::archive_materializer`]。
    pub archive_cache_subdir: Option<&'static str>,
    /// **可浏览归档文件的扩展名**（如 Maven 仓库里的 `.jar`）。
    ///
    /// 为什么是插件数据（红线 15）：哪些文件「本身是库」是生态知识 —— Java 的依赖
    /// 以 `.jar` 分发，Go/Rust 没有这个概念。声明后，文件树里这些文件渲染为可展开
    /// 节点（IDEA 的 jar 库模型），未声明则它们按普通文件处理。
    pub archive_file_extensions: &'static [&'static str],
    /// 源码下载实现（见 [`SourceDownloader`]）；`None` = 该语言不提供「下载源码」。
    ///
    /// 与 [`Self::archive_materializer`] 配对：前者解决「有源码 jar 但没有它」，
    /// 后者解决「有了源码 jar 怎么浏览」。
    pub source_downloader: Option<SourceDownloader>,
}

impl LspPlugin {
    /// Construct a built-in language descriptor (used by `builtins/*` modules).
    #[must_use]
    pub fn builtin(
        language_id: &str,
        extensions: &[&str],
        server_binary: &str,
        server_command: &[&str],
        install: Option<LspInstallMethod>,
    ) -> Self {
        Self {
            language_id: language_id.to_string(),
            extensions: extensions.iter().map(|s| (*s).to_string()).collect(),
            server_binary: server_binary.to_string(),
            server_command: server_command.iter().map(|s| (*s).to_string()).collect(),
            install,
            root_markers: Vec::new(),
            detect_priority: 100,
            auto_start: LspAutoStart::OnFirstFile,
            is_custom: false,
            external_root_probes: Vec::new(),
            external_dependency_entry_probes: Vec::new(),
            archive_materializer: None,
            archive_cache_subdir: None,
            archive_file_extensions: &[],
            source_downloader: None,
            initialization_options: None,
            initialization_options_provider: None,
            extended_client_capabilities: None,
            client_capabilities: None,
            tuning: LspServerTuning::default(),
            root_scope: RootScope::default(),
            request_timeout_ms: None,
            detect_suppressed_by: Vec::new(),
            implementation_reverse: ImplementationReverse::None,
        }
    }

    /// 声明会话根解析范围（默认项目根）。
    #[must_use]
    pub fn with_root_scope(mut self, scope: RootScope) -> Self {
        self.root_scope = scope;
        self
    }

    /// 声明检测压制标记（见 [`LspPlugin::detect_suppressed_by`]）。
    #[must_use]
    pub fn with_detect_suppressed_by(mut self, markers: &[&str]) -> Self {
        self.detect_suppressed_by = markers.iter().map(|s| (*s).to_string()).collect();
        self
    }

    /// 声明外部根探针（见 [`LspPlugin::external_root_probes`]）。
    #[must_use]
    pub fn with_external_root_probes(mut self, probes: &[ExternalRootProbe]) -> Self {
        self.external_root_probes = probes.to_vec();
        self
    }

    /// 声明依赖条目探针（见 [`LspPlugin::external_dependency_entry_probes`]）。
    #[must_use]
    pub fn with_external_dependency_entry_probes(mut self, probes: &[ExternalRootProbe]) -> Self {
        self.external_dependency_entry_probes = probes.to_vec();
        self
    }

    /// 声明归档浏览支持（见 [`LspPlugin::archive_materializer`]）：落盘实现 + 缓存子目录。
    #[must_use]
    pub const fn with_archive_browsing(
        mut self,
        materializer: ArchiveMaterializer,
        cache_subdir: &'static str,
    ) -> Self {
        self.archive_materializer = Some(materializer);
        self.archive_cache_subdir = Some(cache_subdir);
        self
    }

    /// 声明源码下载实现（见 [`LspPlugin::source_downloader`]）。
    #[must_use]
    pub const fn with_source_downloader(mut self, downloader: SourceDownloader) -> Self {
        self.source_downloader = Some(downloader);
        self
    }

    /// 声明可浏览的归档文件扩展名（见 [`LspPlugin::archive_file_extensions`]）。
    #[must_use]
    pub const fn with_archive_file_extensions(
        mut self,
        extensions: &'static [&'static str],
    ) -> Self {
        self.archive_file_extensions = extensions;
        self
    }

    /// 声明实现 → 接口/trait 的反向定位策略（见 [`ImplementationReverse`]）。
    #[must_use]
    pub const fn with_implementation_reverse(mut self, reverse: ImplementationReverse) -> Self {
        self.implementation_reverse = reverse;
        self
    }

    /// Set root marker files for project detection.
    #[must_use]
    pub fn with_root_markers(mut self, markers: &[&str]) -> Self {
        self.root_markers = markers.iter().map(|s| (*s).to_string()).collect();
        self
    }

    /// Set detection priority (lower wins).
    #[must_use]
    pub const fn with_detect_priority(mut self, priority: u32) -> Self {
        self.detect_priority = priority;
        self
    }

    /// 声明客户端单请求超时（见 [`LspPlugin::request_timeout_ms`]）。
    #[must_use]
    pub const fn with_request_timeout_ms(mut self, request_timeout_ms: u32) -> Self {
        self.request_timeout_ms = Some(request_timeout_ms);
        self
    }

    /// Set the auto-start policy.
    #[must_use]
    pub const fn with_auto_start(mut self, auto_start: LspAutoStart) -> Self {
        self.auto_start = auto_start;
        self
    }

    /// Override the server-specific session tuning (probe policy / env injection).
    #[must_use]
    pub const fn with_tuning(mut self, tuning: LspServerTuning) -> Self {
        self.tuning = tuning;
        self
    }

    /// 声明版本探测该跑什么（`binary = None` → 服务器自身）。
    ///
    /// 只改调优的**探测目标**，不动其余字段（调用方无需重复整份 `LspServerTuning`）。
    #[must_use]
    pub const fn with_version_probe(
        mut self,
        binary: Option<&'static str>,
        args: &'static [&'static str],
    ) -> Self {
        self.tuning.version_probe_binary = binary;
        self.tuning.version_probe_args = args;
        self
    }

    /// Set LSP initialization options.
    #[must_use]
    pub fn with_initialization_options(mut self, opts: serde_json::Value) -> Self {
        self.initialization_options = Some(opts);
        self
    }

    /// 设置**运行时** `initializationOptions` 提供者（每次会话创建时求值）。
    #[must_use]
    pub const fn with_initialization_options_provider(
        mut self,
        provider: fn() -> serde_json::Value,
    ) -> Self {
        self.initialization_options_provider = Some(provider);
        self
    }

    /// Set vendor-specific extended client capabilities.
    #[must_use]
    pub fn with_extended_client_capabilities(mut self, caps: serde_json::Value) -> Self {
        self.extended_client_capabilities = Some(caps);
        self
    }

    /// Set extra top-level `capabilities` for this server (merged over the base set).
    #[must_use]
    pub fn with_client_capabilities(mut self, caps: serde_json::Value) -> Self {
        self.client_capabilities = Some(caps);
        self
    }

    /// Build a plugin from a user-defined custom server config.
    pub fn from_custom(cfg: &CustomLspServerConfig) -> Self {
        let binary = cfg
            .command
            .first()
            .cloned()
            .unwrap_or_else(|| cfg.language_id.clone());
        let exts: Vec<String> = cfg
            .file_extensions
            .iter()
            .map(|e| e.trim_start_matches('.').to_lowercase())
            .filter(|e| !e.is_empty())
            .collect();
        Self {
            language_id: cfg.language_id.clone(),
            extensions: exts,
            server_binary: binary,
            server_command: cfg.command.clone(),
            install: None,
            root_markers: cfg.root_markers.clone(),
            // Customs rank after built-ins for primary selection unless markers-only.
            detect_priority: 200,
            auto_start: cfg
                .auto_start
                .as_deref()
                .map(LspAutoStart::parse)
                .unwrap_or(LspAutoStart::OnFirstFile),
            is_custom: true,
            external_root_probes: Vec::new(),
            external_dependency_entry_probes: Vec::new(),
            archive_materializer: None,
            archive_cache_subdir: None,
            archive_file_extensions: &[],
            source_downloader: None,
            initialization_options: cfg.initialization_options.clone(),
            initialization_options_provider: None,
            extended_client_capabilities: None,
            client_capabilities: None,
            tuning: LspServerTuning::default(),
            root_scope: RootScope::default(),
            request_timeout_ms: None,
            detect_suppressed_by: Vec::new(),
            implementation_reverse: ImplementationReverse::None,
        }
    }
}

/// User-defined language server (stored in config.json under `lsp.customServers`).
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CustomLspServerConfig {
    /// Unique identifier for this custom server config.
    pub id: String,
    /// Language identifier (e.g. "proto").
    pub language_id: String,
    /// Optional human-readable display name for the UI.
    #[serde(default)]
    pub display_name: Option<String>,
    /// argv, e.g. ["foo-lsp", "--stdio"]
    pub command: Vec<String>,
    /// File extensions without leading dots, e.g. ["proto", "foo"].
    #[serde(default, rename = "file_extensions", alias = "fileExtensions")]
    pub file_extensions: Vec<String>,
    /// Root marker files for project detection (e.g. ["buf.yaml"]).
    #[serde(default)]
    pub root_markers: Vec<String>,
    /// "onFirstFile" | "onProjectSelect" | "manual"
    #[serde(default)]
    pub auto_start: Option<String>,
    /// Passed as LSP `InitializeParams.initializationOptions`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub initialization_options: Option<serde_json::Value>,
}

/// An extension claimed by more than one language server (later registration wins).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LspExtensionConflict {
    /// File extension that caused the conflict.
    pub extension: String,
    /// Language that won the conflict (last registration wins).
    pub winner_language_id: String,
    /// Languages displaced by the winner.
    pub displaced_language_ids: Vec<String>,
}

/// Global LSP settings stored in config.json under `lsp`.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LspSettings {
    /// Auto-start policy string ("onFirstFile", "onProjectSelect", "manual").
    #[serde(default = "default_auto_start")]
    pub auto_start: String,
    /// Minutes of inactivity before auto-stopping a server.
    #[serde(default = "default_deactivate_minutes")]
    pub deactivate_stop_minutes: u64,
    /// User-defined custom LSP server configurations.
    #[serde(default)]
    pub custom_servers: Vec<CustomLspServerConfig>,
    /// M4 导入策略三态（R4/AC4）：补全接受时是否自动应用附加编辑
    /// ("auto" | "ask" | "never")。纯前端策略，后端只做持久化透传，
    /// 缺字段回落 `auto`（老 config.json 向后兼容）。
    #[serde(default = "default_import_strategy")]
    pub import_strategy: String,
    /// **服务器设置覆盖**：`{ "<languageId>": <settings 子树> }`（自由形状）。
    ///
    /// 形状之所以自由：每个服务器的设置树不同（`java.references.*` /
    /// `rust-analyzer.*` / `gopls.*`），用强类型字段描述它们只能得到一堆
    /// `Option<Value>` —— 那正是「按语言开洞」的变体，不如直接当数据。
    ///
    /// **它是服务器设置的第二层（用户覆盖）的唯一事实源**：
    ///
    /// - 写入：前端设置面板（`LspPanel` 按 [`LspServerSettingSpec`] 表写对应路径）；
    /// - 读取：`LspManager::user_settings_override` 在会话创建与设置推送时取用。
    ///
    /// 缺字段回落空对象（老 config.json 向后兼容，等价于「无用户覆盖」）。
    #[serde(default)]
    pub server_settings: serde_json::Value,
}

fn default_auto_start() -> String {
    "onFirstFile".into()
}

fn default_import_strategy() -> String {
    "auto".into()
}

const fn default_deactivate_minutes() -> u64 {
    30
}

impl Default for LspSettings {
    fn default() -> Self {
        Self {
            auto_start: default_auto_start(),
            deactivate_stop_minutes: default_deactivate_minutes(),
            custom_servers: Vec::new(),
            import_strategy: default_import_strategy(),
            server_settings: serde_json::json!({}),
        }
    }
}

/// Extension → languageId map entry for the frontend.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LspExtensionMapEntry {
    /// File extension (without leading dot).
    pub extension: String,
    /// Language identifier mapped to this extension.
    pub language_id: String,
    /// Server binary name for this entry.
    pub server_name: String,
    /// Whether this mapping comes from a custom server config.
    pub is_custom: bool,
    /// 客户端单请求超时（ms）：仅插件声明时出现（见
    /// [`LspPlugin::request_timeout_ms`]）；缺省即走客户端通用默认。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub request_timeout_ms: Option<u32>,
    /// 实现 → 接口/trait 的反向定位策略（见 [`LspPlugin::implementation_reverse`]）。
    ///
    /// 总是序列化（含 `none`）：它是**每个语言都有**的语义字段，不是可选调优 ——
    /// 缺字段与 `none` 同义会让消费侧多一条回落分支。老前端载荷多一个字段无害。
    pub implementation_reverse: ImplementationReverse,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn install_method_new_has_empty_fallback_chain() {
        let m = LspInstallMethod::new("npm", InstallOp::exec("npm", &["install", "-g", "x"]));
        assert_eq!(m.prerequisite, "npm");
        assert_eq!(m.primary.probe_tool(), "npm");
        assert_eq!(m.primary.command().1, vec!["install", "-g", "x"]);
        assert!(m.fallbacks.is_empty(), "默认无回退链");
    }

    #[test]
    fn install_method_with_fallbacks_attaches_chain_in_order() {
        const CHAIN: &[InstallOp] = &[
            InstallOp::exec("brew", &["install", "x"]),
            InstallOp::script("echo hi"),
        ];
        let m = LspInstallMethod::new("npm", InstallOp::exec("npm", &["i"])).with_fallbacks(CHAIN);
        assert_eq!(m.fallbacks, CHAIN);
    }

    /// `Exec` / `Script` 两种形态的探测目标与展开命令（脚本走 `sh -c body`，
    /// 不再依赖「argv[0] 恰好是 sh」的形状巧合）。
    #[test]
    fn install_op_expands_to_program_and_args() {
        let exec = InstallOp::exec("npm", &["install", "-g", "x"]);
        assert_eq!(exec.probe_tool(), "npm");
        assert_eq!(exec.command(), ("npm", vec!["install", "-g", "x"]));
        assert_eq!(exec.describe(), "npm");

        let script = InstallOp::script(
            "echo one
echo two",
        );
        assert_eq!(script.probe_tool(), "sh");
        assert_eq!(
            script.command(),
            (
                "sh",
                vec![
                    "-c",
                    "echo one
echo two"
                ]
            )
        );
        assert_eq!(script.describe(), "download script");
    }

    /// 通用默认调优：探测版本、不注入 JAVA_HOME、退出宽限为默认值 —— 未声明 tuning
    /// 的插件不受 jdtls 特判影响。
    #[test]
    fn default_tuning_probes_version_without_java_home() {
        let t = LspServerTuning::default();
        assert!(t.version_probe);
        assert!(!t.java_home_from_path);
        assert_eq!(
            t.shutdown_grace_ms, DEFAULT_SHUTDOWN_GRACE_MS,
            "未声明宽限的服务器走通用默认"
        );
    }

    /// 请求超时是**插件数据**（红线 15）：冷启动慢的服务器自行声明，通用插件不声明
    /// → 前端按数据取值，不得按语言名写死（前端同类测试的 Rust 侧镜像）。
    #[test]
    fn plugin_declares_no_request_timeout_by_default() {
        let p = LspPlugin::builtin("go", &["go"], "gopls", &["gopls"], None);
        assert_eq!(p.request_timeout_ms, None, "未声明的插件走前端默认超时");
    }

    #[test]
    fn with_request_timeout_ms_declares_override() {
        let p = LspPlugin::builtin("mylang", &["ml"], "mls", &["mls"], None)
            .with_request_timeout_ms(42_000);
        assert_eq!(p.request_timeout_ms, Some(42_000));
    }

    #[test]
    fn custom_plugin_from_config_declares_no_request_timeout() {
        let p = LspPlugin::from_custom(&CustomLspServerConfig {
            id: "proto".into(),
            language_id: "protobuf".into(),
            display_name: None,
            command: vec!["buf".into(), "lsp".into()],
            file_extensions: vec!["proto".into()],
            root_markers: vec![],
            auto_start: None,
            initialization_options: None,
        });
        assert_eq!(p.request_timeout_ms, None, "自定义 server 走默认超时");
    }

    /// Extension map 字段只在插件**声明了**超时时出现（老前端payload 无该字段仍兼容）。
    #[test]
    fn extension_map_entry_carries_request_timeout_only_when_declared() {
        let base = || LspExtensionMapEntry {
            extension: "ml".into(),
            language_id: "mylang".into(),
            server_name: "mls".into(),
            is_custom: false,
            request_timeout_ms: None,
            implementation_reverse: ImplementationReverse::None,
        };

        let undeclared = serde_json::to_value(base()).expect("serialize");
        assert!(
            undeclared.get("requestTimeoutMs").is_none(),
            "未声明时不出字段"
        );
        assert_eq!(
            undeclared.get("implementationReverse"),
            Some(&serde_json::json!("none")),
            "反向策略总是下发（每个语言都有语义，不是可选调优）"
        );

        let declared = serde_json::to_value(LspExtensionMapEntry {
            request_timeout_ms: Some(42_000),
            implementation_reverse: ImplementationReverse::ImplHeader,
            ..base()
        })
        .expect("serialize");
        assert_eq!(
            declared.get("requestTimeoutMs").and_then(|v| v.as_u64()),
            Some(42_000)
        );
        assert_eq!(
            declared.get("implementationReverse"),
            Some(&serde_json::json!("implHeader"))
        );
    }

    /// 反向策略是插件数据（红线 15）：未声明的插件不提供反向入口（默认 `none`），
    /// 声明了则原样保留 —— 两种情形都不得被注册表或通用模块改写。
    #[test]
    fn plugin_declares_no_implementation_reverse_by_default() {
        let p = LspPlugin::builtin("go", &["go"], "gopls", &["gopls"], None);
        assert_eq!(p.implementation_reverse, ImplementationReverse::None);

        let declared = p.with_implementation_reverse(ImplementationReverse::Implementation);
        assert_eq!(
            declared.implementation_reverse,
            ImplementationReverse::Implementation
        );
    }

    /// 线格式：camelCase 变体名（前端 `LspImplementationReverse` 逐字对应）。
    #[test]
    fn implementation_reverse_serializes_as_camel_case() {
        assert_eq!(
            serde_json::to_value(ImplementationReverse::None).unwrap(),
            serde_json::json!("none")
        );
        assert_eq!(
            serde_json::to_value(ImplementationReverse::Implementation).unwrap(),
            serde_json::json!("implementation")
        );
        assert_eq!(
            serde_json::to_value(ImplementationReverse::ImplHeader).unwrap(),
            serde_json::json!("implHeader")
        );
    }

    #[test]
    fn builtin_plugin_uses_default_tuning() {
        let p = LspPlugin::builtin("go", &["go"], "gopls", &["gopls"], None);
        assert!(p.tuning.version_probe);
        assert!(!p.tuning.java_home_from_path);
        assert_eq!(p.tuning.shutdown_grace_ms, DEFAULT_SHUTDOWN_GRACE_MS);
        assert!(!p.is_custom);
    }

    #[test]
    fn with_tuning_overrides_only_declared_behaviours() {
        let p = LspPlugin::builtin("java", &["java"], "jdtls", &["jdtls"], None).with_tuning(
            LspServerTuning {
                version_probe: false,
                java_home_from_path: true,
                shutdown_grace_ms: 9_000,
                ..LspServerTuning::default()
            },
        );
        assert!(!p.tuning.version_probe);
        assert!(p.tuning.java_home_from_path);
        assert_eq!(p.tuning.shutdown_grace_ms, 9_000);
    }

    /// M4：老 config.json 的 `lsp` 块缺 `importStrategy` → 回落 `auto`
    ///（前端纯策略，后端只做持久化透传；`#[serde(default)]` 语义）。
    #[test]
    fn lsp_settings_missing_import_strategy_falls_back_to_auto() {
        let s: LspSettings = serde_json::from_value(serde_json::json!({
            "autoStart": "onFirstFile",
            "deactivateStopMinutes": 30,
            "customServers": []
        }))
        .expect("parse");
        assert_eq!(s.import_strategy, "auto");
    }

    /// M4：`importStrategy` roundtrip（透传不丢；非法值不由后端校验）。
    #[test]
    fn lsp_settings_import_strategy_roundtrip() {
        let s: LspSettings = serde_json::from_value(serde_json::json!({
            "autoStart": "onFirstFile",
            "deactivateStopMinutes": 30,
            "customServers": [],
            "importStrategy": "never"
        }))
        .expect("parse");
        assert_eq!(s.import_strategy, "never");
        let back = serde_json::to_value(&s).expect("serialize");
        assert_eq!(
            back.get("importStrategy").and_then(|v| v.as_str()),
            Some("never")
        );
    }
}
