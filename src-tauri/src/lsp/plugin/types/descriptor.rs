//! 插件描述符：`LspPlugin` 与 `ImplementationReverse`。

use serde::{Deserialize, Serialize};

use super::archive::ArchiveMaterializer;
use super::install::{LspAutoStart, LspInstallMethod, LspServerTuning};
use super::roots::{ExternalRootProbe, RootScope};
use super::settings::CustomLspServerConfig;
use super::source::SourceDownloader;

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
/// Built-ins are produced by modules under [`super::builtins`](crate::lsp::plugin::builtins); customs via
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
