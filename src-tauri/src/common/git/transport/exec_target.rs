//! `GitTransport` 对 [`ExecTarget`] 的实现（Local / WSL / SSH 分派）。

use anyhow::Result;
use async_trait::async_trait;

use crate::common::executor::factory::{create_executor, ExecTarget};
use crate::common::executor::{collect_child_output, with_default_env, SpawnOptions};

use super::contract::GitTransport;
use super::options::{GitExecOptions, GitRunHooks};
use super::{
    build_git_argv, finish_git_output, git_command_timeout, run_spawn_streaming,
    GIT_TERMINAL_PROMPT, LOCAL_GIT_TIMEOUT,
};
use super::{local, ssh, wsl};

// ── Trait implementation ───────────────────────────────────────────────────

#[async_trait]
impl GitTransport for ExecTarget {
    async fn run_git(&self, args: &[&str], work_dir: &str) -> Result<String> {
        self.run_git_opts(args, work_dir, GitExecOptions::default())
            .await
    }

    async fn run_git_opts(
        &self,
        args: &[&str],
        work_dir: &str,
        opts: GitExecOptions<'_>,
    ) -> Result<String> {
        self.run_git_opts_streaming(args, work_dir, opts, GitRunHooks::none())
            .await
    }

    async fn run_git_opts_streaming(
        &self,
        args: &[&str],
        work_dir: &str,
        opts: GitExecOptions<'_>,
        hooks: GitRunHooks,
    ) -> Result<String> {
        if work_dir.trim().is_empty() {
            return Err(anyhow::anyhow!(
                "git command called with empty work directory"
            ));
        }

        let is_network_op = args
            .first()
            .map(|a| matches!(*a, "push" | "fetch" | "pull" | "clone"))
            .unwrap_or(false);
        // 墙钟策略逐字保持迁移前行为：Local 有上界，WSL/SSH 无（见 git_command_timeout）。
        let timeout = match self {
            ExecTarget::Local => git_command_timeout(args),
            ExecTarget::Wsl { .. } | ExecTarget::Remote { .. } => None,
        };

        // 只读语义默认生效（见 common::executor::env_defaults）：读路径（status 等）不再 refresh index，
        // 避免与 IDE / 用户 git 争 index 锁。见 common::executor::env_defaults 的第一性依据。
        let mut env: Vec<(&str, &str)> = with_default_env("git", opts.env);
        if is_network_op {
            env.push(("GIT_TERMINAL_PROMPT", GIT_TERMINAL_PROMPT));
        }

        let argv = build_git_argv(opts.config_args(), args);
        let arg_refs: Vec<&str> = argv.iter().map(String::as_str).collect();
        let label = format!("git {}", argv.join(" "));

        // 「怎么跑」全部交给 executor：Local 直启（current_dir 原生吃 `\\?\`），
        // WSL/SSH 由 executor 包登录 shell 并渲染 `export …; cd …; exec git …`。
        let spawn = SpawnOptions::new("git", &arg_refs)
            .with_current_dir(work_dir)
            .with_env(&env);
        let output = run_spawn_streaming(self, spawn, &label, timeout, hooks).await?;
        finish_git_output(output, &label)
    }

    async fn run_git_with_stdin(
        &self,
        args: &[&str],
        work_dir: &str,
        opts: GitExecOptions<'_>,
        stdin: &[u8],
    ) -> Result<String> {
        use tokio::io::AsyncWriteExt;

        // 只读语义默认生效（见 common::executor::env_defaults）：读路径（status 等）不再 refresh index，
        // 避免与 IDE / 用户 git 争 index 锁。见 common::executor::env_defaults 的第一性依据。
        let mut env: Vec<(&str, &str)> = with_default_env("git", opts.env);
        env.push(("GIT_TERMINAL_PROMPT", GIT_TERMINAL_PROMPT));

        let full_args = build_git_argv(opts.config_args(), args);
        let arg_refs: Vec<&str> = full_args.iter().map(String::as_str).collect();
        let command = format!("git {}", full_args.join(" "));

        let executor = create_executor(self);
        let mut child = executor
            .spawn_with(
                SpawnOptions::new("git", &arg_refs)
                    .with_current_dir(work_dir)
                    .with_env(&env),
            )
            .await
            .map_err(|e| anyhow::anyhow!("failed to spawn git: {}", e))?;

        if let Some(mut child_stdin) = child.stdin.take() {
            child_stdin
                .write_all(stdin)
                .await
                .map_err(|e| anyhow::anyhow!("failed to write git stdin: {}", e))?;
        }

        let timeout = match self {
            ExecTarget::Local => Some(LOCAL_GIT_TIMEOUT),
            ExecTarget::Wsl { .. } | ExecTarget::Remote { .. } => None,
        };
        let output = match timeout {
            Some(limit) => tokio::time::timeout(limit, collect_child_output(child))
                .await
                .map_err(|_| {
                    anyhow::anyhow!(
                        "git command timed out after {}s: {}",
                        limit.as_secs(),
                        command
                    )
                })?,
            None => collect_child_output(child).await,
        }
        .map_err(|e| anyhow::anyhow!("failed to collect git output: {}", e))?;
        finish_git_output(output, &command)
    }

    fn open_repo(&self, path: &str) -> Option<git2::Repository> {
        match self {
            ExecTarget::Local => git2::Repository::open(path).ok(),
            ExecTarget::Wsl { .. } => None,
            ExecTarget::Remote { .. } => None,
        }
    }

    async fn open_repo_async(&self, path: &str) -> Option<git2::Repository> {
        match self {
            // git2 open 走文件系统（红线 3）：宿主路径必须在阻塞池内打开。
            ExecTarget::Local => {
                let target = self.clone();
                let dir = path.to_string();
                tokio::task::spawn_blocking(move || target.open_repo(&dir))
                    .await
                    .unwrap_or_else(|e| {
                        log::warn!("[git] open repo task failed for `{path}`: {e}");
                        None
                    })
            }
            // WSL / SSH 不碰宿主 fs：与同步核心同语义（None ⇒ 调用方走 shell 兜底）。
            ExecTarget::Wsl { .. } | ExecTarget::Remote { .. } => None,
        }
    }

    fn exec_target(&self) -> ExecTarget {
        self.clone()
    }

    async fn is_git_repo(&self, path: &str) -> bool {
        match self {
            // `.git` 探测同样是阻塞 fs：async 方法里直接调同步 helper 就是「假异步」。
            ExecTarget::Local => {
                let dir = path.to_string();
                tokio::task::spawn_blocking(move || local::is_git_repo_local(&dir))
                    .await
                    .unwrap_or_else(|e| {
                        log::warn!("[git] is_git_repo task failed for `{path}`: {e}");
                        false
                    })
            }
            ExecTarget::Wsl { .. } => wsl::is_git_repo_wsl(self, path).await,
            ExecTarget::Remote { .. } => ssh::is_git_repo_remote(self, path).await,
        }
    }

    /// 脚本形态取数（WSL / SSH 的 `RepoLayout` 合并往返）。
    ///
    /// 只读语义由 `with_default_env("git", ...)` 注入 —— 与 `run_git_opts` 同源，
    /// 因此脚本里的 git 命令也自动带上同一份默认环境（见
    /// `common/executor/env_defaults.rs`，`git-domain.md` §9）。
    ///
    /// 方言门禁：Local 在无 POSIX shell 的平台（Windows `cmd /C`）直接拒绝 ——
    /// 契约见 trait 上的「方言契约」。WSL / SSH 的脚本跑在远端 `bash -lc`，
    /// 与宿主平台无关。
    async fn run_git_script(&self, script: &str, work_dir: &str) -> Result<String> {
        if matches!(self, ExecTarget::Local) && crate::platform::shell_launch::posix_sh().is_none()
        {
            anyhow::bail!(
                "git script needs a POSIX shell, which this platform does not provide \
                 (local repositories must be read through git2): {work_dir}"
            );
        }
        let env = with_default_env("git", &[]);
        let output = crate::core::exec::collect_script(self, script, Some(work_dir), &env)
            .await
            .map_err(|e| anyhow::anyhow!("git script failed to spawn in {work_dir}: {e}"))?;
        if output.exit_code != 0 {
            anyhow::bail!(
                "git script failed in {work_dir}: exit={} stderr={}",
                output.exit_code,
                String::from_utf8_lossy(&output.stderr).trim()
            );
        }
        Ok(String::from_utf8_lossy(&output.stdout).to_string())
    }
}
