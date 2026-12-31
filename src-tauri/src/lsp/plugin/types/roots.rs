//! 会话根范围与外部根探针：`RootScope` / `ExternalRootKind` / `ExternalRootProbe`。

use serde::{Deserialize, Serialize};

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
