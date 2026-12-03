//! DAP 启动期共享支持：构建目录校验、Windows 命令转引、shell argv 构造。
//!
//! 这些是 `commands`（IPC 控制层）与 `manager`（领域编排层）共用的纯逻辑。
//! 独立成模块后两者都依赖本模块，而不是让 `manager`（编排）反向依赖
//! `commands`（控制层）—— 符合依赖倒置：高层编排不依赖控制层。

use crate::common::executor::factory::ExecTarget;
use crate::AppError;

/// Validate the build working directory against the **workspace root**:
/// Local → canonicalize + containment in the workspace root (blocking FS isolated via
/// spawn_blocking); remote → lexical NUL rejection only.
///
/// `workspace_root` 是调用方经 `project_context::ExecWorkspace::root` 得到的**单元根**
/// （主仓 = 项目根；linked worktree = worktree 根）。传入项目根会让默认路径
/// `~/.neeko/worktrees/<name>` 下的调试构建被误拒 —— 那不是「越界」，是基准选错。
pub(crate) async fn resolve_build_dir(
    target: &ExecTarget,
    workspace_root: &str,
    cwd: &str,
) -> Result<String, AppError> {
    match target {
        ExecTarget::Local => {
            let root = workspace_root.to_string();
            let cwd = cwd.to_string();
            tokio::task::spawn_blocking(move || {
                let canonical_root = std::path::Path::new(&root).canonicalize().map_err(|e| {
                    AppError::InvalidInput(format!("invalid workspace root `{root}`: {e}"))
                })?;
                let canonical = std::path::Path::new(&cwd).canonicalize().map_err(|_| {
                    AppError::InvalidInput(format!("build cwd not found or inaccessible: {cwd}"))
                })?;
                if !canonical.starts_with(&canonical_root) {
                    return Err(AppError::InvalidInput(
                        "build cwd is outside the workspace root".into(),
                    ));
                }
                Ok(canonical.to_string_lossy().to_string())
            })
            .await
            .map_err(|e| AppError::Io(e.to_string()))?
        }
        _ => {
            if cwd.contains('\0') {
                return Err(AppError::InvalidInput("build cwd contains NUL".into()));
            }
            Ok(cwd.to_string())
        }
    }
}

/// Rewrite POSIX single-quoted args (`'arg'`) into cmd double quotes (`"arg"`)
/// for a command string destined for Windows `cmd /C` — cmd treats single
/// quotes as literal characters, so the frontend's `cargo test 'name'` shape
/// would otherwise pass `'name'` as part of the test filter. Only the safe
/// identifier shape is rewritten: quoted args with no embedded `"` / `\`
/// (Rust test-name identifiers / relative manifest paths). Args containing
/// `"` / `\` and unterminated quotes are left verbatim.
pub(crate) fn windows_cmd_quote(cmd: &str) -> String {
    let mut out = String::with_capacity(cmd.len());
    let mut rest = cmd;
    loop {
        let Some(open) = rest.find('\'') else {
            out.push_str(rest);
            break;
        };
        out.push_str(&rest[..open]);
        let body = &rest[open + 1..];
        let Some(close) = body.find('\'') else {
            // Unterminated quote: keep the rest verbatim.
            out.push('\'');
            out.push_str(body);
            break;
        };
        let inner = &body[..close];
        if inner.contains(['"', '\\']) {
            // Not the safe identifier shape — keep the single quotes literal.
            out.push('\'');
            out.push_str(inner);
            out.push('\'');
        } else {
            out.push('"');
            out.push_str(inner);
            out.push('"');
        }
        rest = &body[close + 1..];
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn windows_cmd_quote_rewrites_posix_quotes_to_cmd_quotes() {
        assert_eq!(
            windows_cmd_quote("cargo test 'parse_simple' --manifest-path 'src-tauri/Cargo.toml'"),
            "cargo test \"parse_simple\" --manifest-path \"src-tauri/Cargo.toml\""
        );
    }

    #[test]
    fn windows_cmd_quote_leaves_unquoted_command_verbatim() {
        let cmd = "cargo test --no-run --message-format=json";
        assert_eq!(windows_cmd_quote(cmd), cmd);
    }

    #[test]
    fn windows_cmd_quote_handles_quoted_args_at_start_and_end() {
        assert_eq!(windows_cmd_quote("'first' cargo"), "\"first\" cargo");
        assert_eq!(windows_cmd_quote("cargo 'last'"), "cargo \"last\"");
    }

    #[test]
    fn windows_cmd_quote_leaves_unsafe_or_unterminated_quotes_verbatim() {
        // 参数内含双引号（非 Rust 标识符形态）→ 保留单引号，不猜语义。
        let embedded = "cargo test 'a\"b'";
        assert_eq!(windows_cmd_quote(embedded), embedded);
        // 未闭合单引号 → 原样保留。
        let unterminated = "cargo test 'unterminated";
        assert_eq!(windows_cmd_quote(unterminated), unterminated);
    }

    #[test]
    fn windows_cmd_quote_output_has_no_literal_single_quotes() {
        // 转引后命令不再含字面单引号：`cmd /C` 下可解析（标识符参数安全域）。
        let rewritten =
            windows_cmd_quote("cargo test 'parse_simple' --manifest-path 'src-tauri/Cargo.toml'");
        assert!(!rewritten.contains('\''));
    }

    // ── `resolve_build_dir`：基准是**执行单元根**，不是项目根 ──────────────────────

    /// worktree 根在项目根**之外**（默认 `~/.neeko/worktrees/<name>`）时，
    /// 以单元根为基准的校验必须放行 —— 这是本任务修复的核心症状（S1）。
    #[tokio::test]
    async fn resolve_build_dir_accepts_cwd_inside_workspace_root_outside_project_root() {
        let tmp = tempfile::tempdir().expect("tempdir");
        let project_root = tmp.path().join("proj");
        let worktree_root = tmp.path().join("worktrees").join("fix-1");
        let module_dir = worktree_root.join("module-a");
        std::fs::create_dir_all(&project_root).expect("project dir");
        std::fs::create_dir_all(&module_dir).expect("module dir");
        let worktree_root = worktree_root.to_string_lossy().to_string();

        let dir = resolve_build_dir(
            &ExecTarget::Local,
            &worktree_root,
            &module_dir.to_string_lossy(),
        )
        .await
        .expect("cwd inside workspace root must be accepted");
        assert_eq!(dir, module_dir.canonicalize().unwrap().to_string_lossy());
    }

    /// 越出单元根仍必须拒绝（fail-closed）；错误文案不得再声称项目根。
    #[tokio::test]
    async fn resolve_build_dir_rejects_cwd_outside_workspace_root() {
        let tmp = tempfile::tempdir().expect("tempdir");
        let worktree_root = tmp.path().join("worktrees").join("fix-1");
        let outside = tmp.path().join("elsewhere");
        std::fs::create_dir_all(&worktree_root).expect("worktree dir");
        std::fs::create_dir_all(&outside).expect("outside dir");

        let err = resolve_build_dir(
            &ExecTarget::Local,
            &worktree_root.to_string_lossy(),
            &outside.to_string_lossy(),
        )
        .await
        .expect_err("cwd outside workspace root must be rejected");
        assert!(
            err.to_string().contains("workspace root"),
            "expected workspace-root error, got: {err}"
        );
    }

    /// 远端（WSL/SSH）不做 canonicalize，仅做词法 NUL 拒绝 —— 语义不变。
    #[tokio::test]
    async fn resolve_build_dir_remote_only_rejects_nul() {
        let target = ExecTarget::Wsl {
            distro: "Ubuntu".into(),
        };
        assert_eq!(
            resolve_build_dir(&target, "/home/u/wt", "/home/u/wt/mod")
                .await
                .expect("remote passthrough"),
            "/home/u/wt/mod"
        );
        assert!(resolve_build_dir(&target, "/home/u/wt", "bad\0path")
            .await
            .is_err());
    }
}
