//! GitLab CLI (`glab`) wrapper.
//!
//! 与 `gh.rs` 同构：命令一律走 `core::exec`（红线 1/2），不在本文件构造
//! `std::process::Command`。`glab` 没有 `gh -C <path>` 这类定位参数，因此用执行层的
//! `current_dir` 把命令落到仓库目录 —— Local / WSL / SSH 三端由 executor 负责语义。
//!
//! # 仓库目录是**可选**的，不是必填
//!
//! `glab --version` / `glab auth status` 是**机器级**探测，与仓库无关。这类调用用
//! [`GlabCli::machine`] 构造：它不下发 `current_dir`。传空路径下去会让执行层真的
//! `current_dir("")`，Local 直接 `ENOENT`（WSL/SSH 渲染成 `cd '' && …`）—— 结果是
//! 「本机装了 glab，Neeko 永远说没装」。这不是理论风险：它曾经就是实际行为。

use std::path::{Path, PathBuf};

use anyhow::{Context, Result};
use serde::de::DeserializeOwned;

use crate::common::executor::factory::ExecTarget;
use crate::common::executor::ExecError;
use crate::core::exec::collect;

/// 截断长输出时的**字符**上限（不是字节）。
///
/// 按字节切会在非 ASCII 输出上 panic（`byte index N is not a char boundary`），
/// 而这里恰好是「解析失败要报错」的路径 —— 一次 panic 会把原始错误彻底吞掉。
const OUTPUT_EXCERPT_CHARS: usize = 200;

/// 取输出前 [`OUTPUT_EXCERPT_CHARS`] 个字符（按字符边界切，不 panic）。
fn excerpt(text: &str) -> String {
    text.chars().take(OUTPUT_EXCERPT_CHARS).collect()
}

/// Classify common `glab` stderr into stable, user-facing English messages.
///
/// Returns `None` when no known pattern matches (caller falls back to raw output).
#[must_use]
pub fn classify_glab_error(stderr_or_stdout: &str) -> Option<String> {
    let text = stderr_or_stdout.trim();
    if text.is_empty() {
        return None;
    }
    let lower = text.to_ascii_lowercase();

    if lower.contains("401")
        || lower.contains("unauthorized")
        || lower.contains("authentication")
        || text.contains("glab auth login")
        || lower.contains("not logged in")
    {
        return Some(
            "GitLab authentication failed. Run `glab auth login` in a terminal.".to_string(),
        );
    }

    if lower.contains("403") || lower.contains("insufficient") || lower.contains("forbidden") {
        return Some(
            "GitLab denied access to this project. Check your glab token scopes.".to_string(),
        );
    }

    if lower.contains("404") || lower.contains("not found") {
        return Some(
            "GitLab project was not found or you don't have access. Check the remote URL."
                .to_string(),
        );
    }

    if lower.contains("could not resolve host")
        || lower.contains("connection timed out")
        || lower.contains("connection refused")
        || lower.contains("network is unreachable")
    {
        return Some(
            "Network error while contacting GitLab. Check your connection and try again."
                .to_string(),
        );
    }

    None
}

/// Map an executor failure from a `glab` invocation into a user-facing anyhow error.
#[must_use]
pub fn map_glab_exec_error(err: ExecError) -> anyhow::Error {
    match err {
        ExecError::CommandFailed {
            code,
            stdout,
            stderr,
        } => {
            let stderr_text = String::from_utf8_lossy(&stderr);
            let stdout_text = String::from_utf8_lossy(&stdout);
            if let Some(msg) = classify_glab_error(&stderr_text) {
                return anyhow::anyhow!(msg);
            }
            if let Some(msg) = classify_glab_error(&stdout_text) {
                return anyhow::anyhow!(msg);
            }
            anyhow::anyhow!(crate::common::executor::format_command_failed_msg(
                code, &stdout, &stderr
            ))
        }
        other => anyhow::anyhow!("{other}"),
    }
}

/// GitLab CLI (`glab`) wrapper bound to an optional repository and execution target.
pub struct GlabCli {
    /// `None` = 机器级调用（不切换工作目录）。
    repo_path: Option<PathBuf>,
    target: ExecTarget,
}

impl GlabCli {
    /// Create a new `GlabCli` for the given repository and execution target.
    #[must_use]
    pub fn new(repo_path: &Path, target: &ExecTarget) -> Self {
        Self {
            repo_path: Some(repo_path.to_path_buf()),
            target: target.clone(),
        }
    }

    /// 机器级调用：与仓库无关（`--version` / `auth status`）。
    ///
    /// 存在的理由不是方便，而是**语义**：这类命令没有仓库可定位，下发一个假的
    /// 工作目录会让执行层真的去 `cd` 它（空串 = `ENOENT`）。
    #[must_use]
    pub fn machine(target: &ExecTarget) -> Self {
        Self {
            repo_path: None,
            target: target.clone(),
        }
    }

    /// Run a `glab` command and return stdout.
    pub async fn run(&self, args: &[&str]) -> Result<String> {
        // 借用不能跨 `await` 活着到 collect 返回之后？可以 —— 这里 dir 活到函数末尾。
        let dir = self
            .repo_path
            .as_ref()
            .map(|path| path.to_string_lossy().into_owned());
        let output = collect(&self.target, "glab", args, dir.as_deref())
            .await
            .map_err(map_glab_exec_error)?;
        if output.exit_code == 0 {
            Ok(String::from_utf8_lossy(&output.stdout).into_owned())
        } else {
            Err(map_glab_exec_error(ExecError::CommandFailed {
                code: output.exit_code,
                stdout: output.stdout,
                stderr: output.stderr,
            }))
        }
    }

    /// Run a `glab` command and parse stdout as JSON.
    pub async fn run_json<T: DeserializeOwned>(&self, args: &[&str]) -> Result<T> {
        let stdout = self.run(args).await?;
        serde_json::from_str(&stdout)
            .with_context(|| format!("Failed to parse glab output as JSON: {}", excerpt(&stdout)))
    }

    /// Whether `glab` is installed and runnable.
    pub async fn is_installed(&self) -> bool {
        self.run(&["--version"]).await.is_ok()
    }

    /// Whether the user is authenticated with `glab`.
    pub async fn is_authenticated(&self) -> bool {
        self.run(&["auth", "status"]).await.is_ok()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn classifies_auth_failure() {
        let msg = classify_glab_error("401 Unauthorized").expect("should classify");
        assert!(msg.contains("glab auth login"));
    }

    #[test]
    fn classifies_forbidden() {
        let msg = classify_glab_error("403 Forbidden").expect("should classify");
        assert!(msg.contains("denied access"));
    }

    #[test]
    fn classifies_not_found() {
        let msg = classify_glab_error("404 Not Found").expect("should classify");
        assert!(msg.contains("not found"));
    }

    #[test]
    fn classifies_network_error() {
        let msg = classify_glab_error("Could not resolve host: gitlab.com").expect("classified");
        assert!(msg.to_ascii_lowercase().contains("network"));
    }

    #[test]
    fn unknown_stderr_is_not_classified() {
        assert!(classify_glab_error("some unrelated glab message").is_none());
        assert!(classify_glab_error("").is_none());
    }

    /// 机器级调用**不得**下发工作目录。
    ///
    /// 判据是行为而非字段：`GlabCli::machine` 的 `repo_path` 必须为 `None`，因为执行层
    /// 把 `Some("")` 当作「cd 到空路径」并 `ENOENT`（红线 1 的统一接口不替调用方猜语义）。
    /// 这条钉住的是 `is_glab_installed` 恒 `false` 那个事故的根因。
    #[test]
    fn machine_cli_carries_no_working_directory() {
        assert!(GlabCli::machine(&ExecTarget::Local).repo_path.is_none());
    }

    /// 仓库级调用保留目录（与机器级相反），防止「为了修 bug 把两者都置空」。
    #[test]
    fn repo_cli_carries_the_working_directory() {
        let cli = GlabCli::new(Path::new("/tmp/repo"), &ExecTarget::Local);
        assert_eq!(
            cli.repo_path.as_deref(),
            Some(Path::new("/tmp/repo")),
            "仓库级调用必须把 current_dir 交下去"
        );
    }

    /// 非 ASCII 输出在**字符边界**截断，不在字节边界 panic。
    #[test]
    fn excerpt_never_splits_a_multibyte_char() {
        let long = "中".repeat(OUTPUT_EXCERPT_CHARS + 50);
        let cut = excerpt(&long);
        assert_eq!(cut.chars().count(), OUTPUT_EXCERPT_CHARS);
        // 能走到这里就说明没有 panic；再确认内容没被破坏。
        assert!(long.starts_with(&cut));
    }
}
