use super::super::types::{BreakpointSpec, LaunchConfig};

#[must_use]
pub fn bp(file_path: &str, line: u32) -> BreakpointSpec {
    BreakpointSpec {
        file_path: file_path.to_string(),
        line,
        verified: false,
        enabled: true,
    }
}

#[must_use]
pub fn bp_disabled(file_path: &str, line: u32) -> BreakpointSpec {
    BreakpointSpec {
        file_path: file_path.to_string(),
        line,
        verified: false,
        enabled: false,
    }
}

/// 一个最小的 Go launch 配置：`plugin_for("go")` 命中，`build_launch_args` 不会失败。
#[must_use]
pub fn go_launch_config(name: &str) -> LaunchConfig {
    LaunchConfig {
        name: name.to_string(),
        type_: "go".into(),
        request: "launch".into(),
        program: Some("${workspaceFolder}".into()),
        cwd: Some("${workspaceFolder}".into()),
        mode: Some("debug".into()),
        stop_on_entry: Some(false),
        ..Default::default()
    }
}

/// 等待某条件成立（事件是异步派发的：DAP 事件 → `tokio::spawn` → sink 记录）。
///
/// 上限 2s：超时即断言失败，避免用固定 `sleep` 制造偶发红。
pub async fn wait_until<F: Fn() -> bool>(predicate: F) {
    assert!(
        crate::common::testing::wait_until_async(predicate, std::time::Duration::from_secs(2))
            .await,
        "condition not met within 2s"
    );
}
