//! Java 调试适配器（仅 JDTLS 内 java-debug 的 `launch` 形态）。
//!
//! 自写 JVM host（`tools/java-host/` 的 attach-first 路径）已于 2026-12-03 下线：
//! 它需要用户本机 JDK 构建 fat jar，且无 evaluate / 补全。JDTLS 后端（B'）经真机验证
//! 断点、栈、变量、evaluate 全链路，成为唯一路径 —— 本 adapter 只负责把
//! `JavaJdtlsTarget` 组装成 java-debug 的 `launch` 载荷。
//!
//! 会话建立走 `SessionRoutePlan::Connect`（JDTLS 内 DAP 服务器端口），不 spawn 适配器；
//! `resolve_spawn` / `is_available` 保留最小实现仅为满足 trait。

use async_trait::async_trait;
use serde_json::{json, Value};

use crate::common::executor::factory::ExecTarget;
use crate::dap::adapter::DebugAdapterPlugin;
use crate::dap::types::{AdapterKind, AdapterSpawn, HandshakeOrder, LaunchConfig};
use crate::AppError;

/// 把 argv 拼成 java-debug 期望的 `args` **字符串**（shell 语义，双引号转义）。
///
/// 含空白/引号的参数必须被引起来（项目路径可能带空格），否则 java-debug 侧的
/// 命令行解析会把它拆碎。
#[must_use]
pub fn join_launch_args(args: &[String]) -> String {
    args.iter()
        .map(|arg| {
            if arg.is_empty() {
                r#""""#.to_string()
            } else if arg
                .chars()
                .any(|c| c.is_whitespace() || c == '"' || c == '\\')
            {
                let escaped = arg.replace('\\', r"\\").replace('"', "\\\"");
                format!("\"{escaped}\"")
            } else {
                arg.clone()
            }
        })
        .collect::<Vec<_>>()
        .join(" ")
}

/// B' 的 DAP `launch` 载荷：由 JDTLS 进程内的 java-debug server 注入 jdwp 并
/// spawn 被测 JVM。`classPaths` 来自 `vscode.java.resolveClasspath`（真值单源），
/// `mainClass` 为测试链路的 Console Launcher 或应用调试的目标 main 类。
///
/// 缺 `mainClass` / 空 classpath 一律**硬报错**，不猜默认值 —— 猜错会得到
/// "会话 running 但断点永不命中"的静默错（见 design §0.3）。
#[allow(clippy::unnecessary_wraps)]
fn build_launch_payload(cfg: &LaunchConfig, workspace: &str) -> Result<Value, AppError> {
    let main_class = cfg
        .main_class
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| {
            AppError::Dap(
                "Java launch requires \"mainClass\" (the class to run under the debugger). \
                 Set \"mainClass\" in this launch configuration, or start the session from the \
                 editor gutter so Neeko fills it in from the file you are debugging."
                    .into(),
            )
        })?;
    let class_paths: Vec<&str> = cfg
        .classpath
        .iter()
        .map(String::as_str)
        .filter(|e| !e.trim().is_empty())
        .collect();
    if class_paths.is_empty() {
        return Err(AppError::Dap(
            "Java launch requires a non-empty classpath. Neeko gets it from the Java language \
             server (vscode.java.resolveClasspath); if this persists, check that the Java \
             language server has finished importing the project (see its log)."
                .into(),
        ));
    }
    let module_paths: Vec<&str> = cfg
        .module_paths
        .iter()
        .map(String::as_str)
        .filter(|e| !e.trim().is_empty())
        .collect();
    let cwd = cfg.cwd.clone().unwrap_or_else(|| workspace.to_string());
    let mut payload = json!({
        "request": "launch",
        "mainClass": main_class,
        "classPaths": class_paths,
        "modulePaths": module_paths,
        // java-debug 的 `LaunchArguments.args` 是**字符串**（真机实证：传数组会被 Gson 以
        // `Expected STRING but was BEGIN_ARRAY at path $.args` 拒绝，launch 请求被丢弃 →
        // 表现为 "Empty debug session" + 永无 initialized）。故按 shell 语义拼成一行。
        "args": join_launch_args(&cfg.args),
        "cwd": cwd,
        // 规避 OS 命令行长度上限（Windows ~32KB）：S0 真机实测 core 接受该取值。
        "shortenCommandLine": "argfile",
    });
    // `projectName` 是 evaluate 的硬前置（真机实证）——但只发**经 jdt.ls 验证过**的名字：
    // None 时**省略字段**（发空串会被当作一个无效项目名）。
    if let Some(name) = cfg.project_name.as_deref().filter(|n| !n.trim().is_empty()) {
        payload["projectName"] = json!(name);
    }
    Ok(payload)
}

/// Java 调试适配器（仅 JDTLS 的 `launch` 载荷）。
pub struct JavaAdapter;

#[async_trait]
impl DebugAdapterPlugin for JavaAdapter {
    fn kind(&self) -> AdapterKind {
        AdapterKind::Java
    }

    fn matches_type(&self, type_: &str) -> bool {
        matches!(type_, "java" | "junit")
    }

    fn adapter_id(&self) -> &'static str {
        "java"
    }

    fn handshake_order(&self) -> HandshakeOrder {
        // launch 请求完成即收到 initialized → 断点 → configurationDone，与
        // GoAdapter（LaunchBeforeBreakpoints）同序。
        HandshakeOrder::LaunchBeforeBreakpoints
    }

    /// Java 会话只经 JDTLS 的 `Connect` 路由建立，**不 spawn 适配器进程**。
    /// 保留最小实现以满足 trait；任何误入 Spawn 路径的调用立即失败。
    async fn resolve_spawn(
        &self,
        _target: &ExecTarget,
        _adapter_binary: Option<&str>,
    ) -> Result<AdapterSpawn, AppError> {
        Err(AppError::Dap(
            "Java debugging runs through the JDTLS java-debug server and never spawns an adapter"
                .into(),
        ))
    }

    /// 无独立适配器进程可探测；就绪判定由 `JavaDebugCapabilityProvider` 负责。
    async fn is_available(&self, _target: &ExecTarget) -> bool {
        false
    }

    fn build_launch_args(&self, cfg: &LaunchConfig, workspace: &str) -> Result<Value, AppError> {
        build_launch_payload(cfg, workspace)
    }

    fn entry_function_for_stop_on_entry(&self, _stop_on_entry: bool) -> Option<&'static str> {
        // launch 由 JDTLS 内的 java-debug 决定入口；函数断点名称不适用。
        None
    }

    fn install_hint(&self) -> &'static str {
        "Java debugging requires the Java language server (JDTLS) with the java-debug bundle. \
         Install JDTLS from Settings → LSP, then retry once it finishes importing the project."
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::Path;

    #[test]
    fn matches_java_and_junit_types() {
        assert!(JavaAdapter.matches_type("java"));
        assert!(JavaAdapter.matches_type("junit"));
        assert!(!JavaAdapter.matches_type("lldb"));
        assert!(!JavaAdapter.matches_type("go"));
    }

    #[test]
    fn adapter_shape_is_launch_only() {
        assert_eq!(JavaAdapter.adapter_id(), "java");
        assert_eq!(JavaAdapter.kind(), AdapterKind::Java);
        assert_eq!(
            JavaAdapter.handshake_order(),
            HandshakeOrder::LaunchBeforeBreakpoints
        );
        assert!(JavaAdapter.entry_function_for_stop_on_entry(true).is_none());
    }

    /// Java 会话只经 JDTLS 的 `Connect` 路由建立：适配器进程 spawn 路径是**死路径**。
    /// 恒失败 / 恒 false 是刻意的契约 —— 防止未来有人把 spawn 分支接回来。
    #[tokio::test]
    async fn spawn_path_is_a_declared_dead_end() {
        let err = JavaAdapter
            .resolve_spawn(&ExecTarget::Local, None)
            .await
            .expect_err("Java never spawns an adapter process");
        assert!(
            err.to_string().contains("never spawns"),
            "失败原因必须指向 Connect 路由: {err}"
        );
        assert!(
            !JavaAdapter.is_available(&ExecTarget::Local).await,
            "无独立适配器进程可探测；就绪判定归 JavaDebugCapabilityProvider"
        );
    }

    fn java_launch_cfg() -> LaunchConfig {
        LaunchConfig {
            name: "Debug test: testAdd".into(),
            type_: "java".into(),
            request: "launch".into(),
            program: None,
            cwd: Some("/proj".into()),
            args: vec!["execute".into(), "-c".into(), "com.example.CalcTest".into()],
            mode: None,
            pre_launch_task: None,
            stop_on_entry: Some(false),
            classpath: vec![
                "/proj/target/test-classes".into(),
                "  ".into(),
                "/proj/target/classes".into(),
            ],
            main_class: Some("org.junit.platform.console.ConsoleLauncher".into()),
            project_name: Some("s0-demo".into()),
            module_paths: vec![],
        }
    }

    /// B' 的 launch 载荷：mainClass + classPaths（空白项过滤）+ modulePaths +
    /// args + cwd；**不得**出现 attach 专属字段（hostName / port / sourcePaths）。
    #[test]
    fn build_launch_args_produce_launch_payload() {
        let args = JavaAdapter
            .build_launch_args(&java_launch_cfg(), "/proj")
            .expect("launch args");
        assert_eq!(args["request"], "launch");
        assert_eq!(
            args["mainClass"],
            "org.junit.platform.console.ConsoleLauncher"
        );
        assert_eq!(
            args["classPaths"],
            json!(["/proj/target/test-classes", "/proj/target/classes"])
        );
        assert_eq!(args["modulePaths"], json!([]));
        // java-debug 要求 `args` 为**字符串**（数组会被 Gson 以
        // `Expected STRING but was BEGIN_ARRAY at path $.args` 拒绝）。
        assert_eq!(args["args"], json!("execute -c com.example.CalcTest"));
        assert!(args["args"].is_string(), "args 必须是字符串");
        assert_eq!(args["cwd"], "/proj");
        assert_eq!(args["shortenCommandLine"], "argfile");
        // evaluate 的硬前置（真机实证：缺它求值报 "please specify projectName"）。
        assert_eq!(args["projectName"], "s0-demo");
        assert!(args.get("hostName").is_none());
        assert!(args.get("port").is_none());
        assert!(args.get("sourcePaths").is_none());
    }

    /// **生产路径回归（跨 `expand_config` × `build_launch_args`）**。
    ///
    /// 真实链路是 `plan_java_debug` → `launch_session`（内部 `expand_config`）→ adapter 载荷。
    /// 历史 bug：`expand_config` 漏传 `main_class`，于是 B' 的 launch 在到达适配器前丢值，
    /// 报 `Java launch requires "mainClass"`。断言"展开后仍能产出完整载荷"正是该缺口的守卫。
    #[test]
    fn launch_payload_survives_expand_config() {
        let cfg = java_launch_cfg();
        let expanded = crate::dap::config::expand_config(&cfg, Path::new("/proj"), None);
        let args = JavaAdapter
            .build_launch_args(&expanded, "/proj")
            .expect("expand_config 之后仍必须能组出 launch 载荷");
        assert_eq!(
            args["mainClass"],
            "org.junit.platform.console.ConsoleLauncher"
        );
        assert_eq!(args["projectName"], "s0-demo");
        assert_eq!(args["modulePaths"], json!([]));
    }

    /// `args` 拼装：含空白/引号的参数必须被双引号包裹并转义（项目路径可能带空格）。
    #[test]
    fn join_launch_args_quotes_only_when_needed() {
        assert_eq!(
            join_launch_args(&["-m".into(), "com.example.CalcTest#testAdd".into()]),
            "-m com.example.CalcTest#testAdd"
        );
        assert_eq!(
            join_launch_args(&["--reports-dir=/tmp/my proj/.neeko".into()]),
            "\"--reports-dir=/tmp/my proj/.neeko\""
        );
        assert_eq!(join_launch_args(&["a\"b".into()]), "\"a\\\"b\"");
        assert_eq!(join_launch_args(&[String::new()]), "\"\"");
        assert_eq!(join_launch_args(&[]), "");
    }

    #[test]
    fn build_launch_args_launch_carries_module_paths_when_present() {
        let mut cfg = java_launch_cfg();
        cfg.module_paths = vec!["/proj/target/classes".into()];
        let args = JavaAdapter.build_launch_args(&cfg, "/proj").expect("args");
        assert_eq!(args["modulePaths"], json!(["/proj/target/classes"]));
    }

    /// 缺 `mainClass` / 空 classpath 一律硬报错（禁止猜默认值 → 静默不命中）。
    #[test]
    fn build_launch_args_launch_requires_main_class_and_classpath() {
        let mut no_main = java_launch_cfg();
        no_main.main_class = None;
        let err = JavaAdapter
            .build_launch_args(&no_main, "/proj")
            .expect_err("missing mainClass must fail");
        assert!(err.to_string().contains("mainClass"), "{err}");

        let mut blank_main = java_launch_cfg();
        blank_main.main_class = Some("   ".into());
        assert!(JavaAdapter.build_launch_args(&blank_main, "/proj").is_err());

        let mut no_cp = java_launch_cfg();
        no_cp.classpath = vec!["  ".into()];
        let err = JavaAdapter
            .build_launch_args(&no_cp, "/proj")
            .expect_err("empty classpath must fail");
        assert!(err.to_string().contains("classpath"), "{err}");
    }
}
