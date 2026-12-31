//! Plugin types 单测。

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
