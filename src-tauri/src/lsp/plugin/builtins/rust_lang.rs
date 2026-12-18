use super::super::types::{
    ExternalRootKind, ExternalRootProbe, ImplementationReverse, InstallOp, LspInstallMethod,
    LspPlugin,
};

/// rust-analyzer 的扩展能力声明：
///
/// 1. `experimental/runnables` 的客户端能力（`experimental.runnables.kinds`）——
///    实测（1.97.1，2026-09-11）：不声明时该方法不返回结果；声明后按 position 请求
///    可拿到确定性参数（含 workspace member 的 `--package` 与完整测试路径）。
/// 2. `experimental.serverStatusNotification` —— 声明后 RA 才会发
///    `experimental/serverStatus`（`quiescent: bool`）。**消费点**：
///    `notify::handle_server_status_notification`（reader 分发 `experimental/serverStatus`），
///    把「加载中」投影成 busy、`quiescent=true` 才回到 ready —— 声明与消费必须同 diff
///    （红线 14）。实测（1.99.0，2026-10-11）：不声明 0 条；声明后 false → true 各一条。
///
/// 按插件声明而非全局注入：其它语言（gopls / jdtls）的 initialize 载荷保持逐字节不变。
#[must_use]
fn client_capabilities() -> serde_json::Value {
    serde_json::json!({
        "experimental": {
            "runnables": { "kinds": ["cargo", "shell"] },
            "serverStatusNotification": true
        }
    })
}

pub fn plugins() -> Vec<LspPlugin> {
    vec![LspPlugin::builtin(
        "rust",
        &["rs"],
        "rust-analyzer",
        &["rust-analyzer"],
        Some(LspInstallMethod::new(
            "rustup",
            InstallOp::exec("rustup", &["component", "add", "rust-analyzer"]),
        )),
    )
    .with_root_markers(&["Cargo.toml"])
    // 反向定位走 `impl X for Y` 头部的 trait 名 + `definition`：rust-analyzer 1.99.0 的
    // 反向 `textDocument/implementation` **返回自身**（实测），直接用它就是假功能。
    .with_implementation_reverse(ImplementationReverse::ImplHeader)
    .with_detect_priority(10)
    // 冷启动慢（cargo metadata + proc-macro 编译 + 首轮 cargo check + 标准库按需加载）：
    // 实测单请求 18–19s；同仓库存在第二个 rust-analyzer（VS Code）时实测首跳 89s
    // （见 `.trellis/spec/backend/lsp-domain.md`「冷启动就绪语义」）。取 120s（与 jdtls
    // 同款）覆盖竞争环境的最坏观测；红线 15：超时预算是插件数据，不按语言分支。
    .with_request_timeout_ms(120_000)
    .with_client_capabilities(client_capabilities())
    // 外部根探针（子任务 1）：rust stdlib（缺 rust-src 时带可操作 hint）、Cargo Registry。
    .with_external_root_probes(&[
        ExternalRootProbe::exec(
            "rustc",
            &["--print", "sysroot"],
            ExternalRootKind::SdkStdlib,
            // 展示名带版本（`Rust 1.79.0`）。
            "Rust",
            "/lib/rustlib/src/rust/library",
            Some(
                "The Rust standard library sources are not installed. Run `rustup component add rust-src` to install them.",
            ),
        )
        .with_version_probe(
            crate::lsp::plugin::types::VersionProbe::exec("rustc", &["--version"]),
            super::versions::parse_rustc_version,
        ),
        ExternalRootProbe::script(
            "echo \"${CARGO_HOME:-$HOME/.cargo}/registry/src\"",
            ExternalRootKind::DependencyCache,
            "Cargo Registry",
            "",
            None,
        ),
    ])
    .with_external_dependency_entry_probes(&[ExternalRootProbe::exec_with_parser(
        "cargo",
        &["metadata", "--format-version", "1"],
        ExternalRootKind::DependencyCache,
        "",
        "",
        None,
        parse_cargo_metadata_paths,
    )])]
}

/// `cargo metadata` 输出解析：取各 package `manifest_path` 的父目录并去重。
///
/// 解析器放在本插件模块（红线 15：语言知识留在插件文件，通用 runner 只调函数指针）。
/// 畸形 JSON / 缺字段一律回空列表（探针失败整条跳过，由 runner 记日志）。
#[must_use]
fn parse_cargo_metadata_paths(output: &str) -> Vec<String> {
    let Ok(value) = serde_json::from_str::<serde_json::Value>(output) else {
        return Vec::new();
    };
    let Some(packages) = value.get("packages").and_then(|v| v.as_array()) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    let mut seen = std::collections::HashSet::new();
    for pkg in packages {
        let Some(manifest) = pkg.get("manifest_path").and_then(|v| v.as_str()) else {
            continue;
        };
        let Some(parent) = parent_dir(manifest) else {
            continue;
        };
        if seen.insert(parent.clone()) {
            out.push(parent);
        }
    }
    out
}

/// 路径父目录（通用串规则：`/` 与 `\\` 皆可为分隔符；根目录的父目录为 `/`）。
fn parent_dir(path: &str) -> Option<String> {
    let trimmed = path.trim_end_matches(['/', '\\']);
    let idx = trimmed.rfind(['/', '\\'])?;
    let parent = &trimmed[..idx];
    if parent.is_empty() {
        Some("/".to_string())
    } else {
        Some(parent.to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::lsp::plugin::types::ExternalRootProbeOp;

    /// 护栏：rust-analyzer 插件必须声明 `experimental.runnables` 能力 —— 否则
    /// `experimental/runnables` 无结果（实测 1.97.1），P1 的确定性参数全部退化为快路径。
    #[test]
    fn rust_plugin_declares_runnables_client_capability() {
        let plugins = plugins();
        let rust = plugins.first().expect("rust plugin exists");
        let caps = rust
            .client_capabilities
            .as_ref()
            .expect("rust-analyzer must declare client capabilities");
        assert_eq!(
            caps["experimental"]["runnables"]["kinds"],
            serde_json::json!(["cargo", "shell"])
        );
        // 服务端命令与探测元数据不受影响
        assert_eq!(rust.server_binary, "rust-analyzer");
        assert_eq!(rust.root_markers, vec!["Cargo.toml".to_string()]);
    }

    /// 护栏（红线 14：声明与消费同 diff）：`serverStatusNotification` 声明必须存在 ——
    /// 消费点 `notify::handle_server_status_notification`；缺失会让「Running」重新
    /// 早于服务器自述就绪（冷启动请求 18–19s 期间显示 Running）。
    #[test]
    fn rust_plugin_declares_server_status_notification_capability() {
        let plugins = plugins();
        let rust = plugins.first().expect("rust plugin exists");
        let caps = rust
            .client_capabilities
            .as_ref()
            .expect("rust-analyzer must declare client capabilities");
        assert_eq!(
            caps["experimental"]["serverStatusNotification"],
            serde_json::json!(true)
        );
    }

    /// 外部根探针声明护栏（子任务 1）：sysroot 库根（带 rust-src hint）+ Cargo Registry Script，
    /// 条目探针走 cargo metadata 且解析器必须是本模块的函数指针。
    #[test]
    fn rust_plugin_declares_external_root_probes() {
        let all = plugins();
        let rust = all.first().expect("rust plugin exists");
        assert_eq!(rust.external_root_probes.len(), 2, "Rust 声明两条根探针");
        match &rust.external_root_probes[0].op {
            ExternalRootProbeOp::Exec { tool, args } => {
                assert_eq!(*tool, "rustc");
                assert_eq!(args.to_vec(), vec!["--print", "sysroot"]);
            }
            other => panic!("rust stdlib 探针应为 Exec 形态，实为 {other:?}"),
        }
        let stdlib = &rust.external_root_probes[0];
        assert_eq!(stdlib.kind, ExternalRootKind::SdkStdlib);
        assert_eq!(stdlib.label, "Rust");
        assert!(
            stdlib.version_probe.is_some(),
            "rust stdlib 探针必须声明版本探针（展示名要带版本）"
        );
        assert_eq!(stdlib.path_suffix, "/lib/rustlib/src/rust/library");
        let hint = stdlib
            .missing_hint
            .expect("rust stdlib 探针必须带 missing_hint");
        assert!(
            hint.contains("rustup component add rust-src"),
            "hint 必须给出可操作的修法，实为 {hint}"
        );

        match &rust.external_root_probes[1].op {
            ExternalRootProbeOp::Script { body } => {
                assert!(body.contains("CARGO_HOME"), "脚本应优先 CARGO_HOME: {body}");
                assert!(
                    body.contains("registry/src"),
                    "脚本应指向 registry/src: {body}"
                );
            }
            other => panic!("Cargo Registry 探针应为 Script 形态，实为 {other:?}"),
        }
        assert_eq!(
            rust.external_root_probes[1].kind,
            ExternalRootKind::DependencyCache
        );
        assert_eq!(rust.external_root_probes[1].label, "Cargo Registry");
        assert_eq!(rust.external_root_probes[1].path_suffix, "");

        assert_eq!(rust.external_dependency_entry_probes.len(), 1);
        let entry = &rust.external_dependency_entry_probes[0];
        match &entry.op {
            ExternalRootProbeOp::Exec { tool, args } => {
                assert_eq!(*tool, "cargo");
                assert_eq!(args.to_vec(), vec!["metadata", "--format-version", "1"]);
            }
            other => panic!("依赖条目探针应为 Exec 形态，实为 {other:?}"),
        }
        assert!(
            std::ptr::fn_addr_eq(
                entry.parse,
                parse_cargo_metadata_paths as fn(&str) -> Vec<String>
            ),
            "cargo metadata 解析器必须是 rust_lang.rs 的函数指针（语言知识留在插件模块）"
        );
    }

    /// cargo metadata 解析：取各 package `manifest_path` 的父目录并去重。
    #[test]
    fn cargo_metadata_paths_extract_parent_dirs_deduped() {
        let json = r#"{"packages":[
            {"manifest_path":"/repo/crates/a/Cargo.toml"},
            {"manifest_path":"/repo/crates/a/Cargo.toml"},
            {"manifest_path":"/repo/crates/b/Cargo.toml"},
            {"name":"no-manifest"},
            {"manifest_path":42}
        ]}"#;
        assert_eq!(
            parse_cargo_metadata_paths(json),
            vec!["/repo/crates/a".to_string(), "/repo/crates/b".to_string()]
        );
    }

    /// 畸形 JSON 不炸：回空列表（探针失败整条跳过，由 runner 记日志）。
    #[test]
    fn cargo_metadata_paths_survive_malformed_json() {
        assert!(parse_cargo_metadata_paths("not json").is_empty());
        assert!(parse_cargo_metadata_paths("{}").is_empty());
        assert!(parse_cargo_metadata_paths("").is_empty());
    }

    /// 护栏：冷启动慢的服务器必须声明大于通用默认（15s）的请求超时 ——
    /// 实测 definition 冷启动 18–19s、竞争环境下首跳 89s，缺声明会让首次跳转直接超时。
    #[test]
    fn rust_plugin_declares_cold_start_request_timeout() {
        let plugins = plugins();
        let rust = plugins.first().expect("rust plugin exists");
        assert_eq!(
            rust.request_timeout_ms,
            Some(120_000),
            "rust-analyzer 冷启动请求可达 ~89s，必须放大预算"
        );
    }
}
