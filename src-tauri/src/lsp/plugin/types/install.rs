//! 安装配方与会话调优：`LspAutoStart` / `InstallOp` / `LspInstallMethod` / `LspServerTuning`。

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
