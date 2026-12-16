//! `operations` 各子模块共享的常量与 helpers（原先平铺在 `mod.rs`）。
//!
//! **只读 git 语义不在此处声明** —— 它由执行层单点注入（`common::executor::env_defaults.rs`，
//! 经 `core::exec` facade + `common::git::transport` 三端），业务代码禁止逐点补 opts /
//! CLI 标志；依据与护栏见 `.trellis/spec/backend/git-domain.md` §9。

use crate::common::git::transport::{GitExecError, GitTransport};
use anyhow::{bail, Result};

/// 写操作成功后失效该仓库的全部内存缓存（AGENTS.md：缓存失效不得散落调用点遗漏）。
pub(crate) fn invalidate_caches(work_dir: &str) {
    crate::common::git::cache::invalidate_repo_caches(std::path::Path::new(work_dir));
}

/// 仓库 HEAD 的完整 hash；unborn 分支（无提交）→ `None`。
///
/// 探测用 `rev-parse --verify --quiet HEAD`：ref 无法解析时以 **exit 1** 退出
/// （git 源码 `die_no_single_rev` 的稳定行为：`--quiet` 走 1，报错版走 128）。
/// exit 1 → 无 HEAD；其余错误（非仓库 / 权限 / 网络等）一律传播，不误判为 unborn。
/// 行为分支一律走确定性 exit code（`git-domain.md` §11），禁止 stderr 嗅探。
///
/// 复用方：`has_head`（`discard::unstage` / `diff::get_file_diff_shell` 的 HEAD 基线降级）、
/// `operations::get_head_hash`（提交右键菜单的 HEAD 判据）。
pub(crate) async fn resolve_head_hash(
    transport: &dyn GitTransport,
    work_dir: &str,
) -> Result<Option<String>> {
    match transport
        .run_git(&["rev-parse", "--verify", "--quiet", "HEAD"], work_dir)
        .await
    {
        Ok(output) => Ok(Some(output.trim().to_string())),
        Err(e) => match e.downcast_ref::<GitExecError>() {
            Some(ge) if ge.exit_code == 1 => Ok(None),
            _ => Err(e),
        },
    }
}

/// 仓库是否有可解析的 HEAD（unborn 分支 → `false`）。
pub(crate) async fn has_head(transport: &dyn GitTransport, work_dir: &str) -> Result<bool> {
    Ok(resolve_head_hash(transport, work_dir).await?.is_some())
}

/// Validate a commit-hash-like argument (no flags, no whitespace/control chars).
///
/// 前端传入的 commit hash / revision 在消费前统一过这一道（`log_query` 查询与写操作共用）：
/// 拒绝空串、`-` 前缀（防参数注入）与空白/控制字符。
pub(crate) fn normalize_commit_hash(input: &str) -> Result<String> {
    if input.chars().any(char::is_control) {
        bail!("commit hash contains control characters");
    }
    let trimmed = input.trim();
    if trimmed.is_empty() {
        bail!("commit hash must not be empty");
    }
    if trimmed.starts_with('-') {
        bail!("commit hash must not start with '-'");
    }
    if trimmed.chars().any(|c| c.is_whitespace() || c.is_control()) {
        bail!("commit hash contains invalid characters");
    }
    Ok(trimmed.to_string())
}

/// Validate a branch ref argument (no flags, no whitespace/control chars).
///
/// merge/rebase 的目标 ref 与 push_branch 的分支名在消费前统一过这一道：
/// 拒绝空串、`-` 前缀（防参数注入）与空白/控制字符。语义与
/// [`normalize_commit_hash`] 同族，但独立函数以免分支名形态误伤合法 hash 校验。
pub(crate) fn normalize_branch_ref(input: &str) -> Result<String> {
    if input.chars().any(char::is_control) {
        bail!("branch ref contains control characters");
    }
    let trimmed = input.trim();
    if trimmed.is_empty() {
        bail!("branch ref must not be empty");
    }
    if trimmed.starts_with('-') {
        bail!("branch ref must not start with '-'");
    }
    if trimmed.chars().any(|c| c.is_whitespace() || c.is_control()) {
        bail!("branch ref contains invalid characters");
    }
    Ok(trimmed.to_string())
}

/// 解析 worktree_path：空字符串视为「未指定 worktree」，回落项目根目录。
#[must_use]
pub fn resolve_worktree_path<'a>(worktree_path: &'a Option<String>, wd: &'a str) -> &'a str {
    match worktree_path.as_deref() {
        Some(p) if !p.trim().is_empty() => p,
        _ => wd,
    }
}
