use super::super::types::{ImplementationReverse, InstallOp, LspInstallMethod, LspPlugin};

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
    .with_detect_priority(5)]
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 探测目标必须是 `go version`：`gopls --version` 会报
    /// `flag provided but not defined: -version`（LSP 日志 warn + 版本 unknown）。
    #[test]
    fn go_plugin_probes_the_toolchain_not_gopls() {
        let p = plugins().remove(0);
        assert_eq!(p.tuning.version_probe_binary, Some("go"));
        assert_eq!(p.tuning.version_probe_args, &["version"]);
        assert!(p.tuning.version_probe);
    }
}
