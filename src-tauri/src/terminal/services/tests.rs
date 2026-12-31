//! Terminal services 单测。

use super::{
    is_within_workspace_root, remote_shell_prefix, remote_shell_script, resolve_terminal_cwd,
};
use crate::common::executor::factory::ExecTarget;

#[test]
fn remote_shell_prefix_quotes_cwd_and_session_id() {
    let script = remote_shell_prefix("/tmp/a b'c", "sid'quote");
    assert!(script.contains("export NEEKO_SESSION_ID='sid'\\''quote';"));
    assert!(script.contains("cd '/tmp/a b'\\''c' || exit 1"));
}

#[test]
fn remote_shell_prefix_does_not_allow_extra_commands() {
    let script = remote_shell_prefix("/tmp/x; touch /tmp/pwned", "sid");
    assert!(script.contains("cd '/tmp/x; touch /tmp/pwned' || exit 1"));
    assert_eq!(script.matches("touch /tmp/pwned").count(), 1);
}

/// 前缀**不带结尾换行**：它由 argv 送达（`-c '<script>'`），不是「往 tty 敲一行」。
///
/// 旧实现带 `\n` 并写进 tty 输入流 —— 交互式 shell 把它当用户键入回显，用户会看到
/// 一行自己没敲过的命令（长命令还会因 readline 折行显示两遍）。
#[test]
fn the_prefix_carries_no_trailing_newline() {
    let script = remote_shell_prefix("/tmp/x", "sid");
    assert!(
        !script.ends_with('\n'),
        "argv 形态不得带结尾换行：{script:?}"
    );
    assert!(!script.contains('\n'), "单行脚本不得含换行：{script:?}");
}

/// 完整脚本以 `exec "$SHELL" -l -i` 收尾。
///
/// `-i` 不可省：`-c` 执行完就退出，少了它终端会立即结束。
/// 形态必须是 argv（`exec`），否则中间那层 shell 会吞掉 Ctrl-D / 作业控制 / 退出码。
#[test]
fn the_script_hands_over_to_an_interactive_login_shell() {
    let script = remote_shell_script("/srv/app", "sid");
    assert!(
        script.ends_with(r#"exec "${SHELL:-bash}" -l -i"#),
        "必须以交互式登录 shell 收尾：{script:?}"
    );
    assert!(
        script.starts_with("export NEEKO_SESSION_ID='sid'"),
        "会话身份必须在同一脚本里 export：{script:?}"
    );
    assert!(script.contains("cd '/srv/app' || exit 1"), "{script:?}");
}

/// 回显问题的结构性判据：脚本只在 argv 里出现一次，**不经过 tty 输入流**。
///
/// 这条测试钉的是「形态」而不是「有没有调用某个函数」——`remote_shell_script`
/// 的消费方只有 `terminal/remote/session.rs` 的 `channel.exec(...)`；一旦有人改回
/// `channel.data(script)`，脚本就会回到 tty 输入流并被回显。
#[test]
fn the_script_is_meant_for_argv_not_for_tty_input() {
    let script = remote_shell_script("/srv/app", "sid");
    assert!(
        !script.contains('\n'),
        "argv 脚本不得是多行（多行意味着它被当成逐行输入）：{script:?}"
    );
}

/// 缺省（无覆盖）= 工作区根；主仓与工作树两态同构。
#[tokio::test]
async fn resolve_defaults_to_workspace_root() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().to_string_lossy().to_string();
    let cwd = resolve_terminal_cwd(&ExecTarget::Local, &root, None)
        .await
        .unwrap();
    // 根经 CheckoutPath 归一（macOS 临时目录是符号链接根），期望值同源推导。
    let expected = dir
        .path()
        .canonicalize()
        .unwrap()
        .to_string_lossy()
        .to_string();
    assert_eq!(cwd, expected);
}

/// 覆盖值为根之内的子目录 → 归一后返回该子目录。
#[tokio::test]
async fn resolve_accepts_subdirectory_override() {
    let dir = tempfile::tempdir().unwrap();
    let sub = dir.path().join("module-a");
    std::fs::create_dir_all(&sub).unwrap();
    let root = dir.path().to_string_lossy().to_string();
    let cwd = resolve_terminal_cwd(&ExecTarget::Local, &root, Some(&sub.to_string_lossy()))
        .await
        .unwrap();
    let canonical_root = dir
        .path()
        .canonicalize()
        .unwrap()
        .to_string_lossy()
        .to_string();
    assert!(
        is_within_workspace_root(&canonical_root, &cwd),
        "cwd {cwd} 必须在根 {canonical_root} 内"
    );
}

/// 覆盖值落在根之外 → 显式 `InvalidInput`（不静默回落主仓）。
#[tokio::test]
async fn resolve_rejects_override_outside_root() {
    let root_dir = tempfile::tempdir().unwrap();
    let outside_dir = tempfile::tempdir().unwrap();
    let root = root_dir.path().to_string_lossy().to_string();
    let outside = outside_dir.path().to_string_lossy().to_string();
    let err = resolve_terminal_cwd(&ExecTarget::Local, &root, Some(&outside))
        .await
        .unwrap_err();
    assert!(
        matches!(err, crate::AppError::InvalidInput(_)),
        "越界覆盖必须 InvalidInput，实为 {err:?}"
    );
}

/// 纯判据：相等 / 子目录 / 前缀碰撞（`/repo-other`）/ 根尾分隔符。
#[test]
fn within_root_boundary_cases() {
    assert!(is_within_workspace_root("/repo", "/repo"));
    assert!(is_within_workspace_root("/repo", "/repo/mod"));
    assert!(is_within_workspace_root("/repo/", "/repo/mod"));
    assert!(!is_within_workspace_root("/repo", "/repo-other"));
    assert!(!is_within_workspace_root("/repo", "/elsewhere"));
}
