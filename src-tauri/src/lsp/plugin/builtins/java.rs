use super::super::types::{
    ExternalRootKind, ExternalRootProbe, InstallOp, LspInstallMethod, LspPlugin, LspServerTuning,
};
use super::java_install::jdtls_fallbacks;

pub fn plugins() -> Vec<LspPlugin> {
    vec![LspPlugin::builtin(
        "java",
        &["java"],
        "jdtls",
        &["jdtls"],
        // 回退（platform/jdtls）：Unix 走 brew → 官方发行版下载。npm 主路径在
        // fnm/nvm 等 shell-init PATH 下不可解析时被跳过（installer 逐方法探测）。
        Some(
            LspInstallMethod::new(
                "Node.js (npm), Homebrew, or official download",
                InstallOp::exec("npm", &["install", "-g", "@eclipse-wtp/jdtls"]),
            )
            .with_fallbacks(jdtls_fallbacks()),
        ),
    )
    .with_root_markers(&["pom.xml", "build.gradle", "build.gradle.kts"])
    .with_detect_priority(40)
    // jdtls 经 ClientPreferences.isClassFileContentSupported 门控类文件跳转：
    // NavigateToDefinitionHandler 在返回 jdt:// 目标前检查该值。JDT 只从
    // `initializationOptions.extendedClientCapabilities` 读取（ClientPreferences
    // 构造器签名 `(ClientCapabilities, Map)`，Map 即 initializationOptions，
    // 与 Zed 的 jdtls 扩展同式）：放在 `capabilities` 下 JDT 永远看不见。
    // 缺此字段 JDK/依赖符号的 definition 直接回空（hover 不受影响）。
    // B'（JDTLS 后端）的 linchpin：把 java-debug 插件作为 `bundles` 注入 jdtls，
    // 否则 `vscode.java.startDebugSession` 不会注册，能力探测必然报 BundleMissing。
    // 载荷**在会话创建时求值**（`bundles` 必须指向真实存在的绝对路径，而该文件可能
    // 由 Neeko 稍后才下载）—— 正因如此"下载后重启会话"才真的生效。
    .with_initialization_options_provider(java_initialization_options)
    // 只声明**真的实现了**的能力（Annex：声明即行为契约，服务器据此切通道）。
    //
    // 两条被删掉的假声明（2026-09-18 实测，勿回退）：
    // - `resolveAdditionalTextEditsSupport`：本栈不发 `completionItem/resolve`，
    //   声明 true 会让 jdtls 把 import 编辑全推到 resolve（33 候选 0 个带附加编辑）
    //   → Java 自动导包失效；不声明则 33 个全带。
    // - `progressReportProvider`：本栈只处理标准 `$/progress`，声明 true 会让 jdtls
    //   独占走 `language/progressReport`（43 条 / 标准 0 条）→ 导入进度全丢；不声明则
    //   回退标准通道（36 条 begin/report/end，含 `Synchronizing projects` 等）。
    // 要恢复任一声明，前提是先实现对应通道。
    .with_extended_client_capabilities(serde_json::json!({
        "classFileContentsSupport": true
    }))
    // jdtls 的两项调优（原为 session 层的 `language_id == "java"` + bool 开关）：
    // - `--version` = 完整 OSGi JVM 启动，且并发探测会在 data 目录锁上互相挂死
    //   → 跳过探测（版本降级为 unknown）；
    // - 注入 PATH `java` 推导的 JAVA_HOME（Tooling JDK 语义）。
    .with_tuning(LspServerTuning {
        version_probe: false,
        java_home_from_path: true,
        // Eclipse 在收到 `exit` 之后才 checkpoint 整棵资源树（大工程可达数秒）。
        // 硬杀会把 `0.snap` 截断到半写状态 → 下次启动 `SaveManager.restore()`
        // 抛 ObjectNotFoundException → Application error（现场见 11-12 任务 research）。
        shutdown_grace_ms: 10_000,
        ..LspServerTuning::default()
    })
    // 首请求超时：JVM + Eclipse/OSGi 冷启动常超通用预算（原为前端
    // `languageId === 'java'` 分支，见 `lspClientManager`）。声明在此 = 第二个
    // 同形态服务器无需改前端。
    .with_request_timeout_ms(120_000)
    // 外部根探针（子任务 1）：JDK Sources（JavaHome 臂拼 /lib/src.zip）、Maven Repository。
    // 无依赖条目探针（Maven 仓库整体不进 Quick Open，见父任务 design §5）。
    // 归档浏览（子任务 4 补强）：JDK `src.zip` 与 Maven `-sources.jar` 都能展开到
    // 包目录 + `.java` 叶子（IDEA 式）。落盘复用既有 `java-src-cache` 布局 ——
    // 于是树里点开与跳转打开是**同一个 tab**（同一份源码一种身份）。
    .with_archive_browsing(
        crate::lsp::java_source_materializer::materialize_archive_entry,
        crate::dap::adapter::java::source_path::CACHE_DIR_NAME,
    )
    // Maven 仓库里的依赖以 `.jar` 分发：声明后它们渲染为**可展开节点**（IDEA 的
    // jar 库模型），展开即列包目录与 `.class`/`.java` 条目 —— 否则按扩展名过滤时
    // 它们会被当作「非源码文件」全部丢弃，树里只剩一串空目录。
    .with_archive_file_extensions(&["jar"])
    // 「下载源码」（IDEA 的 Download Sources）：从 Maven 布局反解坐标并取
    // `<stem>-sources.jar`。生态知识在 `java_sources`，通用通道在 `lsp::source_download`。
    .with_source_downloader(super::java_sources::download_sources)
    .with_external_root_probes(&[
        ExternalRootProbe::java_home(
            ExternalRootKind::Archive,
            // 展示名带版本（`JDK 21.0.2`）：IDEA 展示的是 SDK 名称 + 版本，用户能一眼
            // 看出项目用的是哪个 JDK。版本读 `<JAVA_HOME>/release`（`java -version`
            // 打 stderr 且依赖 PATH，不可靠）。
            "JDK",
            "/lib/src.zip",
            None,
        )
        .with_version_probe(
            // 读 JDK home 下的 `release`（`JAVA_VERSION="21.0.2"`）。基准是**探针自己
            // 解析出的 JDK home**，不靠 `$JAVA_HOME` / `command -v java` 猜 —— macOS 的
            // `/usr/bin/java` 是 stub，猜出来是 `/usr`，`/usr/release` 不存在。
            crate::lsp::plugin::types::VersionProbe::file_under_root("release"),
            super::versions::parse_java_version,
        ),
        // 位置知识（`MAVEN_REPO` 优先，否则 `~/.m2/repository`）与下载链路同源
        // （`java_sources::{MAVEN_REPO_ENV, MAVEN_REPO_HOME_FALLBACK}`），写成数据而不是
        // shell 脚本：Windows 本地的 shell 是 `cmd /C`，`${X:-…}` 只会被原样打印。
        ExternalRootProbe::env_or_home(
            super::java_sources::MAVEN_REPO_ENV,
            super::java_sources::MAVEN_REPO_HOME_FALLBACK,
            ExternalRootKind::DependencyCache,
            "Maven Repository",
            "",
            None,
        ),
    ])]
}

/// jdtls 的 `initializationOptions`：java-debug bundle + import/settings。
///
/// 每次会话创建时求值（见 [`LspPlugin::initialization_options_provider`]）。
fn java_initialization_options() -> serde_json::Value {
    java_initialization_options_for(&crate::lsp::java_debug_bundle::bundle_path())
}

/// 路径参数化版本（免环境变量，便于单测）。
fn java_initialization_options_for(bundle: &std::path::Path) -> serde_json::Value {
    use crate::lsp::java_debug_bundle::{download_url, existing_bundle_at};

    let mut options = serde_json::json!({
        "settings": {
            "java": {
                "import": {
                    "maven": { "enabled": true },
                    "gradle": { "enabled": true }
                },
                // 保持 interactive（对齐 VSCode / Zed）：该键作用于**整个 Java 编辑会话**，
                // 不为调试便利全局放开；classpath 新鲜度由 resolveClasspath 按需保证。
                "configuration": { "updateBuildConfiguration": "interactive" },
                // **默认值所有权**（2026-12-08 实测）：本插件声明的
                // `extendedClientCapabilities.classFileContentsSupport` 与 jdtls 的
                // `java.references.includeDecompiledSources` 是**同一扇门的两个半扇**
                // （`JDTUtils.searchDecompiledSources` 的字节码里两条 AND 门控），
                // 后者默认 `true` —— 即“能力由我们解锁、开关却继承服务器默认”。
                //
                // 进入那条路径后必炸：jdtls 把 `OccurrencesFinder.initialize(...)`
                // 的失败消息 **pop 掉** 就继续用 `fRoot`，对不支持的 AST 节点抛
                // `NullPointerException: this.fRoot is null` ⇒ 整个
                // `textDocument/references` 变成 JSON-RPC error response
                // （前端表现为 “Find References Failed”）。
                //
                // 故显式关闭：凡由我们的能力声明解锁的服务器路径，其开关必须出现在
                // 本载荷里，不得留给服务器默认值。护栏测试
                // `java_declared_capability_implies_explicit_decompiled_reference_gate`
                // 机械校验这对同源关系。
                //
                // 代价：JDK / 三方 jar 符号的 Find References 不再列出「反编译源码内部
                // 的自引用」（本就是 `jdt://` 虚拟文档）；带 `-sources.jar` 的依赖仍走
                // 真实源码（`java-src-cache` 机制），不受影响。
                "references": { "includeDecompiledSources": false }
            }
        }
    });

    // bundles 只在**已就绪**（存在且结构合法）时注入：jdtls 的
    // `BundleUtils.loadBundles` 对不存在/损坏的路径会报错，可能连带影响整个 Java
    // 语言服务器 —— 宁可让能力探测报 `BundleMissing` 并给出下载指引。
    match existing_bundle_at(bundle) {
        Some(ready) => {
            options["bundles"] = serde_json::json!([ready.to_string_lossy()]);
        }
        None => {
            log::warn!(
                "[java-debug] bundle not ready at {}; the JDTLS debug backend will report \
                 BundleMissing until it is downloaded from {}",
                bundle.display(),
                download_url()
            );
        }
    }
    options
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::lsp::plugin::builtins::java_sources::{MAVEN_REPO_ENV, MAVEN_REPO_HOME_FALLBACK};
    use crate::lsp::plugin::types::ExternalRootProbeOp;

    /// jdtls 的 `extendedClientCapabilities` 契约：**只声明我们真的实现了的能力**。
    ///
    /// `progressReportProvider` 的教训（2026-09-18 实测）：它是"客户端处理
    /// `language/progressReport` 私有进度通道"的声明。本栈只处理标准 `$/progress`，
    /// 声明 true 后 jdtls 会**独占**走私有通道（实测标准通道 0 条）→ Java 项目导入
    /// 进度完全不可见；不声明则回退标准通道（36 条 begin/report/end）。
    ///
    /// `resolveAdditionalTextEditsSupport` 的教训（2026-09-18）：它是"客户端能通过
    /// `completionItem/resolve` 取回附加编辑"的声明。曾经声明 true，而本栈（Rust
    /// transport + `@codemirror/lsp-client`）**从不发送 `completionItem/resolve`**
    /// → jdtls 遂把 import 编辑全部推迟到 resolve（实测：声明 true 时 `List` 的 33 个
    /// 候选 **0** 个带 `additionalTextEdits`；声明 false 时 **33** 个全带）。
    /// 即 Java 的自动导包被我们自己的一句假声明扣住。要恢复该声明，必须先真正实现
    /// resolve 通道，否则能力声明与实现不符就是"静默功能缺失"。
    #[test]
    fn java_plugin_advertises_only_implemented_extended_capabilities() {
        let plugin = plugins()
            .into_iter()
            .find(|p| p.language_id == "java")
            .expect("java builtin plugin must exist");
        let caps = plugin
            .extended_client_capabilities
            .as_ref()
            .expect("java 插件必须声明 extendedClientCapabilities");
        assert_eq!(caps["classFileContentsSupport"], serde_json::json!(true));
        assert!(
            caps.get("resolveAdditionalTextEditsSupport").is_none(),
            "不得声明 resolveAdditionalTextEditsSupport：本栈没有 completionItem/resolve，\
             声明它会让 jdtls 把 import 编辑藏起来（Java 自动导包失效）"
        );
        assert!(
            caps.get("progressReportProvider").is_none(),
            "不得声明 progressReportProvider：本栈未处理 language/progressReport。\
             实测 A/B（未导入工程 + pom.xml）：声明 true → language/progressReport 43 条、\
             标准 $/progress 0 条（进度全部丢失）；不声明 → 标准 $/progress 36 条\
             （Synchronizing projects / Building / Initialize Workspace，含百分比）"
        );
    }

    /// 外部根探针声明护栏（子任务 1）：JDK Sources 走 JavaHome 臂、Maven Repository 走
    /// `EnvOrHome` 数据形态（与下载链路同一对常量）；Java **不声明**依赖条目探针
    /// （Maven 仓库整体不进 Quick Open）。
    #[test]
    fn java_plugin_declares_external_root_probes() {
        let plugin = plugins()
            .into_iter()
            .find(|p| p.language_id == "java")
            .expect("java builtin plugin must exist");
        assert_eq!(plugin.external_root_probes.len(), 2, "Java 声明两条根探针");
        assert_eq!(
            plugin.external_root_probes[0].op,
            ExternalRootProbeOp::JavaHome,
            "JDK Sources 必须走 JavaHome 臂（复用 resolve_java_home 的环境分片缓存）"
        );
        let jdk = &plugin.external_root_probes[0];
        assert_eq!(jdk.kind, ExternalRootKind::Archive);
        assert_eq!(jdk.label, "JDK");
        assert!(
            jdk.version_probe.is_some(),
            "JDK 探针必须声明版本探针（展示名要带版本，对齐 IDEA 的 SDK 名称 + 版本）"
        );
        assert_eq!(jdk.path_suffix, "/lib/src.zip");
        assert_eq!(jdk.missing_hint, None);

        let maven = &plugin.external_root_probes[1];
        assert_eq!(
            maven.op,
            ExternalRootProbeOp::EnvOrHome {
                env: MAVEN_REPO_ENV,
                home_fallback: MAVEN_REPO_HOME_FALLBACK,
            },
            "Maven Repository 探针必须是 EnvOrHome 数据形态：POSIX 脚本在 Windows 本地（cmd /C）跑不出结果"
        );
        assert_eq!(MAVEN_REPO_ENV, "MAVEN_REPO");
        assert_eq!(
            MAVEN_REPO_HOME_FALLBACK, ".m2/repository",
            "缺省到 ~/.m2/repository"
        );
        assert_eq!(maven.kind, ExternalRootKind::DependencyCache);
        assert_eq!(maven.label, "Maven Repository");
        assert_eq!(maven.path_suffix, "");

        assert!(
            plugin.external_dependency_entry_probes.is_empty(),
            "Java 无依赖条目探针"
        );
    }

    /// L1/L2 回归：jdtls 的两项特判（跳过 --version 探测、注入 JAVA_HOME）声明在
    /// **插件自身**，session 层只读 `plugin.tuning` —— 不再按 `language_id == "java"`
    /// 分支。重命名/新增第二个 Java 系服务器无需改 session。
    #[test]
    fn java_plugin_declares_jdtls_tuning() {
        let plugin = plugins()
            .into_iter()
            .find(|p| p.language_id == "java")
            .expect("java builtin plugin must exist");
        assert!(
            !plugin.tuning.version_probe,
            "jdtls 的 --version 会启动完整 OSGi JVM，必须跳过探测"
        );
        assert!(
            plugin.tuning.java_home_from_path,
            "jdtls 需要 PATH java 推导的 JAVA_HOME（Tooling JDK）"
        );
        // 退出宽限同理必须是**插件数据**：Eclipse 的 checkpoint 远比一般服务器慢，
        // 写通用默认值等于把它截断（红线 15：语言差异落数据，不落 `language_id` 分支）。
        assert!(
            plugin.tuning.shutdown_grace_ms > crate::lsp::plugin::types::DEFAULT_SHUTDOWN_GRACE_MS,
            "jdtls 的退出宽限必须显著大于通用默认（Eclipse checkpoint 在 exit 之后）"
        );
    }

    /// jdtls 首请求超时同样应是**插件数据**（原为前端 `languageId === 'java'` 分支）：
    /// JVM + Eclipse 冷启动常超通用预算，第二个 Java 系服务器声明同一字段即可，
    /// 无需前端改代码。
    #[test]
    fn java_plugin_declares_long_request_timeout() {
        let plugin = plugins()
            .into_iter()
            .find(|p| p.language_id == "java")
            .expect("java builtin plugin must exist");
        assert_eq!(
            plugin.request_timeout_ms,
            Some(120_000),
            "jdtls 冷启动慢，需声明大超时"
        );
    }

    /// L7 回归：jdtls 回退链是**显式**的 `Exec(brew)` → `Script(sh -c …)`，
    /// 不再靠「argv[0] 恰好是 sh」的形状巧合被当作可探测工具；截断/解压类
    /// 非 argv 安装法由此可被表达。
    #[cfg(unix)]
    #[test]
    fn java_fallback_chain_is_explicit_exec_then_script() {
        let plugin = plugins()
            .into_iter()
            .find(|p| p.language_id == "java")
            .expect("java builtin plugin must exist");
        let install = plugin.install.as_ref().expect("java 有安装配方");
        assert_eq!(install.primary.probe_tool(), "npm", "首选仍是 npm");
        assert_eq!(install.fallbacks.len(), 2, "Unix 回退链：brew → 官方下载");
        assert_eq!(install.fallbacks[0].probe_tool(), "brew");
        match install.fallbacks[1] {
            InstallOp::Script { shell, body } => {
                assert_eq!(shell, "sh", "脚本形态探测 sh");
                assert!(
                    body.contains("download.eclipse.org/jdtls"),
                    "第二项应为官方发行版下载脚本"
                );
            }
            other => panic!("第二项应为 Script 形态，实为 {other:?}"),
        }
    }

    /// Windows 无 POSIX 回退（brew 不存在、下载脚本依赖 sh）→ 回退链为空。
    #[cfg(windows)]
    #[test]
    fn java_has_no_fallback_on_windows() {
        let plugin = plugins()
            .into_iter()
            .find(|p| p.language_id == "java")
            .expect("java builtin plugin must exist");
        assert!(plugin.install.as_ref().expect("配方").fallbacks.is_empty());
    }

    /// 其余 builtin 不得携带 jdtls 特判（调优是插件局部数据，不会泄漏到通用插件）。
    #[test]
    fn non_java_builtins_keep_generic_tuning() {
        for p in super::super::all_builtin_plugins() {
            if p.language_id == "java" {
                continue;
            }
            assert!(p.tuning.version_probe, "{} 应保持默认探测", p.language_id);
            assert!(
                !p.tuning.java_home_from_path,
                "{} 不应注入 JAVA_HOME",
                p.language_id
            );
            assert_eq!(
                p.tuning.shutdown_grace_ms,
                crate::lsp::plugin::types::DEFAULT_SHUTDOWN_GRACE_MS,
                "{} 的退出宽限必须保持通用默认（jdtls 特判不得泄漏）",
                p.language_id
            );
        }
    }
}

#[cfg(test)]
mod initialization_options_tests {
    use super::*;
    use crate::lsp::java_debug_bundle::DEBUG_PLUGIN_FILE;

    fn valid_bundle_at(dir: &std::path::Path) -> std::path::PathBuf {
        let path = dir.join(DEBUG_PLUGIN_FILE);
        let mut body = vec![b'z'; 600 * 1024];
        body[..4].copy_from_slice(b"PK\x03\x04");
        body[100..110].copy_from_slice(b"plugin.xml");
        std::fs::write(&path, &body).expect("write");
        path
    }

    /// import / updateBuildConfiguration 必须与业界默认一致（`interactive`）。
    #[test]
    fn java_options_carry_import_settings_and_interactive_build() {
        let tmp = tempfile::tempdir().expect("tempdir");
        let opts = java_initialization_options_for(&tmp.path().join("absent.jar"));
        assert_eq!(opts["settings"]["java"]["import"]["maven"]["enabled"], true);
        assert_eq!(
            opts["settings"]["java"]["import"]["gradle"]["enabled"],
            true
        );
        assert_eq!(
            opts["settings"]["java"]["configuration"]["updateBuildConfiguration"],
            "interactive"
        );
    }

    /// bundle 未就绪 → **不注入** bundles（避免 jdtls 因坏路径报错）；
    /// 就绪 → 注入其绝对路径。
    #[test]
    fn java_options_inject_bundles_only_when_ready() {
        let tmp = tempfile::tempdir().expect("tempdir");

        let absent = java_initialization_options_for(&tmp.path().join("absent.jar"));
        assert!(
            absent.get("bundles").is_none(),
            "未就绪时不得注入 bundles（坏路径会拖垮 Java 语言服务器）"
        );

        let ready = valid_bundle_at(tmp.path());
        let opts = java_initialization_options_for(&ready);
        assert_eq!(
            opts["bundles"],
            serde_json::json!([ready.to_string_lossy()])
        );
    }

    /// 能力声明 ↔ 受门控设置的**同源校验**（纯函数，故「会红」的两条反例可直接测）。
    ///
    /// 为什么需要它：`classFileContentsSupport` 是 `JDTUtils.searchDecompiledSources`
    /// 的第一道门（`PreferenceManager.isClientSupportsClassFileContent()`），
    /// `java.references.includeDecompiledSources` 是**第二道**门，两者是 AND。
    /// 只声明前者、把后者留给服务器默认值 = 我们解锁了一条自己没管的路径。
    ///
    /// 返回 `Some(原因)` 表示违约；`None` 表示合规。
    fn decompiled_reference_gate_violation(
        caps: Option<&serde_json::Value>,
        options: &serde_json::Value,
    ) -> Option<String> {
        let class_file_contents = caps
            .and_then(|c| c.get("classFileContentsSupport"))
            .and_then(serde_json::Value::as_bool)
            .unwrap_or(false);
        if !class_file_contents {
            // 未声明该能力时，jdtls 根本不会进入反编译引用路径 —— 无需约束。
            return None;
        }
        match options
            .get("settings")
            .and_then(|s| s.get("java"))
            .and_then(|j| j.get("references"))
            .and_then(|r| r.get("includeDecompiledSources"))
        {
            Some(serde_json::Value::Bool(false)) => None,
            Some(other) => Some(format!(
                "classFileContentsSupport=true 时 java.references.includeDecompiledSources \
                 必须显式为 false，实为 {other}。jdtls 在该路径上把 \
                 OccurrencesFinder.initialize() 的失败消息 pop 掉后继续用 fRoot，\
                 对不支持的 AST 节点必 NPE ⇒ 整个 textDocument/references 变成 error response"
            )),
            None => Some(
                "classFileContentsSupport=true 时 java.references.includeDecompiledSources \
                 必须显式声明为 false；缺失即继承 jdtls 的 true 默认值，会启用一条 \
                 jdtls 上游必 NPE 的反编译引用路径（2026-12-08 实测，hodor-register）"
                    .to_string(),
            ),
        }
    }

    /// AC1：能力解锁的反编译引用路径，其开关必须**由我们显式关闭**（不继承服务器默认）。
    #[test]
    fn java_options_disable_decompiled_source_references() {
        let tmp = tempfile::tempdir().expect("tempdir");
        let opts = java_initialization_options_for(&tmp.path().join("absent.jar"));
        assert_eq!(
            opts["settings"]["java"]["references"]["includeDecompiledSources"],
            serde_json::json!(false),
            "必须显式关闭反编译源码内的引用搜索：jdtls 该路径对不支持的 AST 必 NPE，\
             会使整个 Find References 以 error response 失败"
        );
    }

    /// AC2（护栏本体）：用**真实插件数据**跑同源校验 —— 声明能力就必须管住受门控设置。
    #[test]
    fn java_declared_capability_implies_explicit_decompiled_reference_gate() {
        let plugin = plugins()
            .into_iter()
            .find(|p| p.language_id == "java")
            .expect("java builtin plugin must exist");
        let opts = (plugin
            .initialization_options_provider
            .expect("java 插件必须提供动态 initializationOptions"))();
        let violation = decompiled_reference_gate_violation(
            plugin.extended_client_capabilities.as_ref(),
            &opts,
        );
        assert_eq!(violation, None, "护栏违约：{violation:?}");
    }

    /// AC2 的**反例**：护栏必须在两种退化形态下变红，否则它只是装饰。
    ///
    /// 形态一（缺失键）＝本次事故的原始形态：能力声明在，开关留给服务器默认。
    /// 形态二（显式 true）＝有人「为了恢复反编译引用」把它打开。
    #[test]
    fn decompiled_reference_gate_rejects_missing_and_true() {
        let caps = serde_json::json!({ "classFileContentsSupport": true });

        // 形态一：`settings.java.references` 整段缺失（继承 jdtls 默认 true）。
        let missing = serde_json::json!({ "settings": { "java": { "import": {} } } });
        assert!(
            decompiled_reference_gate_violation(Some(&caps), &missing).is_some(),
            "缺键必须违约：jdtls 默认 includeDecompiledSources=true"
        );

        // 形态二：显式 true。
        let explicit_true = serde_json::json!({
            "settings": { "java": { "references": { "includeDecompiledSources": true } } }
        });
        assert!(
            decompiled_reference_gate_violation(Some(&caps), &explicit_true).is_some(),
            "显式 true 必须违约（会重新打开 NPE 路径）"
        );

        // 形态三：显式 false ＝ 合规。
        let explicit_false = serde_json::json!({
            "settings": { "java": { "references": { "includeDecompiledSources": false } } }
        });
        assert_eq!(
            decompiled_reference_gate_violation(Some(&caps), &explicit_false),
            None
        );

        // 形态四：未声明该能力时不受约束（能力与门控必须成对，不搞单边约束）。
        assert_eq!(
            decompiled_reference_gate_violation(None, &missing),
            None,
            "未声明 classFileContentsSupport 时该路径不可达，不应强制设置"
        );
        let without = serde_json::json!({ "classFileContentsSupport": false });
        assert_eq!(
            decompiled_reference_gate_violation(Some(&without), &missing),
            None
        );
    }

    /// 插件本身通过 provider 暴露该载荷（而非静态值）。
    #[test]
    fn java_plugin_declares_dynamic_initialization_options() {
        let plugin = plugins()
            .into_iter()
            .find(|p| p.language_id == "java")
            .expect("java builtin plugin must exist");
        assert!(
            plugin.initialization_options_provider.is_some(),
            "jdtls 的 bundles 必须在会话创建时求值"
        );
        let opts = (plugin.initialization_options_provider.expect("provider"))();
        assert_eq!(
            opts["settings"]["java"]["configuration"]["updateBuildConfiguration"],
            "interactive"
        );
    }
}
