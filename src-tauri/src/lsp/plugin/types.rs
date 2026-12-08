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
