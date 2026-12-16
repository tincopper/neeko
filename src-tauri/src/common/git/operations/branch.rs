// Git operations — branch sub-module (split from operations.rs God File).

use super::invalidate_caches;
use super::normalize_branch_ref;
use super::normalize_commit_hash;
use crate::common::git::transport::GitTransport;
use crate::common::types::GitBranchRef;
use anyhow::Result;

/// 切换到指定分支（工作区随之更新）。
pub async fn checkout_branch(
    transport: &dyn GitTransport,
    work_dir: &str,
    branch: &GitBranchRef,
) -> Result<()> {
    match branch {
        GitBranchRef::Local { name } => {
            transport.run_git(&["checkout", name], work_dir).await?;
        }
        GitBranchRef::Remote { remote, name } => {
            let remote_ref = format!("{remote}/{name}");
            transport
                .run_git(
                    &["checkout", "--track", "-b", name, remote_ref.as_str()],
                    work_dir,
                )
                .await?;
        }
    }
    invalidate_caches(work_dir);
    Ok(())
}

/// Create a branch: `git branch <branch_name> [<start_point>]`
pub async fn create_branch(
    transport: &dyn GitTransport,
    work_dir: &str,
    branch_name: &str,
    start_point: Option<&str>,
) -> Result<()> {
    let mut args: Vec<&str> = vec!["branch", branch_name];
    if let Some(sp) = start_point {
        args.push(sp);
    }
    transport.run_git(&args, work_dir).await?;
    invalidate_caches(work_dir);
    Ok(())
}

/// Delete a branch: `git branch -d <branch_name>` (force: `-D`)
pub async fn delete_branch(
    transport: &dyn GitTransport,
    work_dir: &str,
    branch_name: &str,
    force: bool,
) -> Result<()> {
    let flag = if force { "-D" } else { "-d" };
    transport
        .run_git(&["branch", flag, branch_name], work_dir)
        .await?;
    invalidate_caches(work_dir);
    Ok(())
}

/// Rename a branch: `git branch -m <old_name> <new_name>`
pub async fn rename_branch(
    transport: &dyn GitTransport,
    work_dir: &str,
    old_name: &str,
    new_name: &str,
) -> Result<()> {
    transport
        .run_git(&["branch", "-m", old_name, new_name], work_dir)
        .await?;
    invalidate_caches(work_dir);
    Ok(())
}

/// Create and switch to a new branch: `git checkout -b <branch_name>`
pub async fn create_and_switch_branch(
    transport: &dyn GitTransport,
    work_dir: &str,
    branch_name: &str,
) -> Result<()> {
    transport
        .run_git(&["checkout", "-b", branch_name], work_dir)
        .await?;
    invalidate_caches(work_dir);
    Ok(())
}

/// Merge a branch/ref into the current branch: `git merge <ref>`
pub async fn merge_branch(
    transport: &dyn GitTransport,
    work_dir: &str,
    branch_ref: &str,
) -> Result<()> {
    let branch_ref = normalize_branch_ref(branch_ref)?;
    transport
        .run_git(&["merge", branch_ref.as_str()], work_dir)
        .await?;
    invalidate_caches(work_dir);
    Ok(())
}

/// Rebase the current branch onto a branch/ref: `git rebase <ref>`
pub async fn rebase_branch(
    transport: &dyn GitTransport,
    work_dir: &str,
    branch_ref: &str,
) -> Result<()> {
    let branch_ref = normalize_branch_ref(branch_ref)?;
    transport
        .run_git(&["rebase", branch_ref.as_str()], work_dir)
        .await?;
    invalidate_caches(work_dir);
    Ok(())
}

/// Checkout detached HEAD
pub async fn checkout_detached(
    transport: &dyn GitTransport,
    work_dir: &str,
    commit_hash: &str,
) -> Result<()> {
    let hash = normalize_commit_hash(commit_hash)?;
    transport
        .run_git(&["checkout", hash.as_str()], work_dir)
        .await?;
    invalidate_caches(work_dir);
    Ok(())
}
