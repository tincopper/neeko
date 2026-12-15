// Git operations — commit sub-module (split from operations.rs God File).

use super::invalidate_caches;
use super::normalize_commit_hash;
use super::resolve_head_hash;
use crate::common::git::operations::stage::stage_files;
use crate::common::git::transport::{GitExecOptions, GitRunHooks, GitTransport};
use crate::common::types::ResetMode;
use crate::project::types::CommitResult;
use anyhow::{bail, Result};

/// 提交前守卫：`git ls-files -u -- <paths>` 输出非空 = index 存在 unmerged 条目
/// （merge/rebase 冲突未解决）。`stage_files`（git add）会清除 unmerged 标记，
/// 直接提交会把未解决冲突当作已解决，故必须在 stage 之前拦截。
async fn ensure_no_unmerged(
    transport: &dyn GitTransport,
    work_dir: &str,
    file_paths: &[String],
) -> Result<()> {
    let mut args: Vec<&str> = vec!["ls-files", "-u", "--"];
    args.extend(file_paths.iter().map(|p| p.as_str()));
    let output = transport.run_git(&args, work_dir).await?;
    if !output.trim().is_empty() {
        bail!(
            "Cannot commit: unresolved merge conflict in selected files (resolve conflicts first)"
        );
    }
    Ok(())
}

/// 提交指定路径已暂存的内容，返回提交结果。
pub async fn commit_files(
    transport: &dyn GitTransport,
    work_dir: &str,
    file_paths: &[String],
    message: &str,
    hooks: GitRunHooks,
) -> Result<CommitResult> {
    if !file_paths.is_empty() {
        ensure_no_unmerged(transport, work_dir, file_paths).await?;
        stage_files(transport, work_dir, file_paths).await?;
    }
    // commit 会触发 pre-commit hook（eslint / tsc 等）：输出实时进 Console。
    let output = transport
        .run_git_opts_streaming(
            &["commit", "-m", message],
            work_dir,
            GitExecOptions::default(),
            hooks,
        )
        .await?;
    invalidate_caches(work_dir);
    let hash = crate::common::git::parsers::extract_commit_hash_from_output(&output);
    Ok(CommitResult {
        success: true,
        hash: hash.unwrap_or_default(),
        message: message.to_string(),
    })
}

/// Cherry-pick a commit: `git cherry-pick <commit_hash>`
pub async fn cherry_pick(
    transport: &dyn GitTransport,
    work_dir: &str,
    commit_hash: &str,
) -> Result<()> {
    let hash = normalize_commit_hash(commit_hash)?;
    transport
        .run_git(&["cherry-pick", hash.as_str()], work_dir)
        .await?;
    invalidate_caches(work_dir);
    Ok(())
}

/// Revert a commit: `git revert --no-edit <commit_hash>`
pub async fn revert(transport: &dyn GitTransport, work_dir: &str, commit_hash: &str) -> Result<()> {
    let hash = normalize_commit_hash(commit_hash)?;
    transport
        .run_git(&["revert", "--no-edit", hash.as_str()], work_dir)
        .await?;
    Ok(())
}

/// Reset the current branch (HEAD) to a commit: `git reset --<mode> <commit_hash>`.
pub async fn reset_to_commit(
    transport: &dyn GitTransport,
    work_dir: &str,
    commit_hash: &str,
    mode: ResetMode,
) -> Result<()> {
    let hash = normalize_commit_hash(commit_hash)?;
    let flag = match mode {
        ResetMode::Soft => "--soft",
        ResetMode::Mixed => "--mixed",
        ResetMode::Hard => "--hard",
    };
    transport
        .run_git(&["reset", flag, hash.as_str()], work_dir)
        .await?;
    invalidate_caches(work_dir);
    Ok(())
}

/// Undo the current HEAD commit: `git reset --soft HEAD~1` (changes stay staged).
pub async fn undo_commit(transport: &dyn GitTransport, work_dir: &str) -> Result<()> {
    transport
        .run_git(&["reset", "--soft", "HEAD~1"], work_dir)
        .await?;
    invalidate_caches(work_dir);
    Ok(())
}

/// Create a tag: `git tag -a <name> -m <message> [<target>]`.
pub async fn create_tag(
    transport: &dyn GitTransport,
    work_dir: &str,
    name: &str,
    message: &str,
    target: Option<&str>,
) -> Result<()> {
    let target = match target {
        Some(raw) => Some(normalize_commit_hash(raw)?),
        None => None,
    };
    let mut args: Vec<&str> = vec!["tag", "-a", name, "-m", message];
    if let Some(target) = target.as_deref() {
        args.push(target);
    }
    transport.run_git(&args, work_dir).await?;
    invalidate_caches(work_dir);
    Ok(())
}

/// Current HEAD commit hash; `None` for an unborn branch.
pub async fn get_head_hash(transport: &dyn GitTransport, work_dir: &str) -> Result<Option<String>> {
    resolve_head_hash(transport, work_dir).await
}
