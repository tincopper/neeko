use super::connection::validate_connection_project;
use super::lifecycle::detach_project_lsp;
use crate::common::testing::wait_until;
use crate::lsp::LspManager;
use crate::project::types::ProjectEnvironment;
use std::sync::Arc;

const TEST_PROJECT_PATH: &str = "/tmp/neeko-remove-project-lsp-test";
const TEST_LANGUAGE: &str = "rust";

/// R3/AC3：删除项目必须真的拆掉该项目的 LSP 会话。
///
/// 事故形态：`remove_project` 只关终端 + 停 watcher，不动 LSP ⇒ jdtls JVM /
/// rust-analyzer 活到应用退出；同路径重新添加时 `is_alive` 还会复用旧进程
/// （旧 exec target、旧会话根）。
#[test]
fn remove_project_closes_lsp_sessions() {
    let manager = Arc::new(LspManager::new_default());
    manager.insert_stub_session_for_test(TEST_PROJECT_PATH, TEST_LANGUAGE);
    assert_eq!(
        manager.session_language_ids_for_project(TEST_PROJECT_PATH),
        vec![TEST_LANGUAGE.to_string()],
        "夹具必须先真的把会话登记进 store，否则下面断言只是空转"
    );

    detach_project_lsp(&manager, Some(TEST_PROJECT_PATH));

    assert!(
        wait_until(
            || manager
                .session_language_ids_for_project(TEST_PROJECT_PATH)
                .is_empty(),
            std::time::Duration::from_secs(5),
        ),
        "删除项目必须摘除该 path 的全部 LSP 会话（否则服务器活到应用退出）"
    );
}

/// 路径不可得（项目已不存在）时不得 panic / 不得误杀 —— 仅跳过拆除。
#[test]
fn missing_project_path_skips_lsp_teardown() {
    let manager = Arc::new(LspManager::new_default());
    manager.insert_stub_session_for_test(TEST_PROJECT_PATH, TEST_LANGUAGE);

    detach_project_lsp(&manager, None);

    assert_eq!(
        manager.session_language_ids_for_project(TEST_PROJECT_PATH),
        vec![TEST_LANGUAGE.to_string()],
        "没有路径就不肯猜：不得摘除任何会话"
    );
}

fn remote(host: &str, port: u16, username: &str) -> ProjectEnvironment {
    ProjectEnvironment::Remote {
        host: host.to_string(),
        port,
        username: username.to_string(),
        auth: crate::common::connection::types::AuthMethod::Password("x".to_string()),
    }
}

/// 远端 POSIX 绝对路径在任何宿主上都必须通过 —— 判定不得依赖宿主 `Path` 语义
/// （Windows 上 `/home/u/x` 不是 absolute，用宿主语义会把整类 SSH 项目拦在门外）。
#[test]
fn a_posix_remote_path_is_accepted_on_every_host() {
    assert!(
        validate_connection_project("app", "/srv/app", &remote("h", 22, "u")).is_ok(),
        "POSIX 绝对路径是远端项目的正常形态"
    );
    assert!(
        validate_connection_project("app", "srv/app", &remote("h", 22, "u")).is_err(),
        "相对路径必须拒绝"
    );
}

#[test]
fn a_local_project_still_needs_a_host_absolute_path() {
    let dir = tempfile::tempdir().expect("tempdir");
    let absolute = dir.path().to_string_lossy().to_string();

    assert!(validate_connection_project("app", &absolute, &ProjectEnvironment::Local).is_ok());
    assert!(
        validate_connection_project("app", "relative/dir", &ProjectEnvironment::Local).is_err(),
        "Local 用宿主语义判定绝对路径"
    );
}

/// 红线 8 的形态校验：穿越与非法身份一律在命令边界拦下（不靠 `canonicalize`，
/// 因为远端路径本机不存在）。
#[test]
fn a_path_with_parent_dir_or_a_broken_identity_is_refused() {
    let env = remote("h", 22, "u");
    assert!(validate_connection_project("app", "/srv/../../etc", &env).is_err());
    assert!(validate_connection_project("app", "", &env).is_err());
    assert!(validate_connection_project("", "/srv/app", &env).is_err());
    assert!(validate_connection_project("app", "/srv/app", &remote("", 22, "u")).is_err());
    assert!(validate_connection_project("app", "/srv/app", &remote("h", 22, "  ")).is_err());
    assert!(validate_connection_project("app", "/srv/app", &remote("h", 0, "u")).is_err());
}
