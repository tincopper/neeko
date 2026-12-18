use super::super::types::{
    ExternalRootKind, ExternalRootProbe, ImplementationReverse, InstallOp, LspInstallMethod,
    LspPlugin,
};

pub fn plugins() -> Vec<LspPlugin> {
    vec![LspPlugin::builtin(
        "go",
        &["go"],
        "gopls",
        &["gopls"],
        Some(LspInstallMethod::new(
            "go",
            InstallOp::exec("go", &["install", "golang.org/x/tools/gopls@latest"]),
        )),
    )
    .with_root_markers(&["go.mod", "go.work", "go.sum"])
    // 版本探测跑 `go version`（而不是 `gopls --version`）：
    // - gopls 不支持 GNU 风格的 `--version` —— 会输出 `flag provided but not defined: -version`
    //   并在 LSP 日志里留一条 warn，版本元数据也降级为 unknown；
    // - gopls 的行为由 **Go 工具链版本**约束（最低 Go 版本、语言特性支持），
    //   子菜单里显示 `go1.2x.y` 比服务器自身版本更有诊断价值。
    .with_version_probe(Some("go"), &["version"])
    // 反向定位：gopls 的 `textDocument/implementation` 双向可用（接口方法 → 实现、
    // 实现 → 接口，实测 v0.23.0），无需语法兜底。
    .with_implementation_reverse(ImplementationReverse::Implementation)
    // 外部根探针（子任务 1）：GOROOT（拼 /src）、Module Cache，及 `go list` 依赖条目。
    .with_external_root_probes(&[
        ExternalRootProbe::exec(
            "go",
            &["env", "GOROOT"],
            ExternalRootKind::SdkStdlib,
            // 展示名带版本（`Go 1.22.3`）：固定 "GOROOT" 对用户零信息量。
            "Go",
            "/src",
            None,
        )
        .with_version_probe(
            crate::lsp::plugin::types::VersionProbe::exec("go", &["version"]),
            super::versions::parse_go_version,
        ),
        ExternalRootProbe::exec(
            "go",
            &["env", "GOMODCACHE"],
            ExternalRootKind::DependencyCache,
            "Module Cache",
            "",
            None,
        ),
    ])
    .with_external_dependency_entry_probes(&[ExternalRootProbe::exec(
        "go",
        &["list", "-m", "-f", "{{.Dir}}", "all"],
        ExternalRootKind::DependencyCache,
        "",
        "",
        None,
    )])
    .with_detect_priority(5)]
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::lsp::plugin::types::ExternalRootProbeOp;

    /// 探测目标必须是 `go version`：`gopls --version` 会报
    /// `flag provided but not defined: -version`（LSP 日志 warn + 版本 unknown）。
    /// 外部根探针声明护栏（子任务 1）：GOROOT/GOMODCACHE 两根 + `go list` 条目都必须是插件数据，
    /// 通用 runner 不认语言名（红线 15）。
    #[test]
    fn go_plugin_declares_external_root_probes() {
        let p = plugins().remove(0);
        assert_eq!(p.external_root_probes.len(), 2, "Go 声明两条根探针");
        match &p.external_root_probes[0].op {
            ExternalRootProbeOp::Exec { tool, args } => {
                assert_eq!(*tool, "go");
                assert_eq!(args.to_vec(), vec!["env", "GOROOT"]);
            }
            other => panic!("GOROOT 探针应为 Exec 形态，实为 {other:?}"),
        }
        assert_eq!(p.external_root_probes[0].kind, ExternalRootKind::SdkStdlib);
        // 展示名带版本（`Go 1.22.3`）；固定 "GOROOT" 对用户零信息量。
        assert_eq!(p.external_root_probes[0].label, "Go");
        assert!(
            p.external_root_probes[0].version_probe.is_some(),
            "GOROOT 探针必须声明版本探针（展示名要带版本）"
        );
        assert_eq!(p.external_root_probes[0].path_suffix, "/src");
        assert_eq!(p.external_root_probes[0].missing_hint, None);

        match &p.external_root_probes[1].op {
            ExternalRootProbeOp::Exec { tool, args } => {
                assert_eq!(*tool, "go");
                assert_eq!(args.to_vec(), vec!["env", "GOMODCACHE"]);
            }
            other => panic!("Module Cache 探针应为 Exec 形态，实为 {other:?}"),
        }
        assert_eq!(
            p.external_root_probes[1].kind,
            ExternalRootKind::DependencyCache
        );
        assert_eq!(p.external_root_probes[1].label, "Module Cache");
        assert_eq!(p.external_root_probes[1].path_suffix, "");

        assert_eq!(p.external_dependency_entry_probes.len(), 1);
        match &p.external_dependency_entry_probes[0].op {
            ExternalRootProbeOp::Exec { tool, args } => {
                assert_eq!(*tool, "go");
                assert_eq!(args.to_vec(), vec!["list", "-m", "-f", "{{.Dir}}", "all"]);
            }
            other => panic!("依赖条目探针应为 Exec 形态，实为 {other:?}"),
        }
    }

    #[test]
    fn go_plugin_probes_the_toolchain_not_gopls() {
        let p = plugins().remove(0);
        assert_eq!(p.tuning.version_probe_binary, Some("go"));
        assert_eq!(p.tuning.version_probe_args, &["version"]);
        assert!(p.tuning.version_probe);
    }
}
