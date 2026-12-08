// Git operations — info sub-module (split from operations.rs God File).

use crate::common::git::operations::worktree::list_worktrees;
use crate::common::git::provider::detect_provider;
use crate::common::git::transport::GitTransport;
use crate::project::types::{GitBranchInfo, GitInfo, GitProvider};
use anyhow::Result;

/// 经 transport（shell）查询仓库信息：分支 + provider 检测，三端一致。
pub async fn get_git_info_shell(transport: &dyn GitTransport, work_dir: &str) -> Result<GitInfo> {
    let branch_info = get_git_branch_info_shell(transport, work_dir).await?;
    // 检测 Git 提供商
    let remote_url = transport
        .run_git(&["remote", "get-url", "origin"], work_dir)
        .await
        .unwrap_or_default();
    let git_provider = if remote_url.trim().is_empty() {
        GitProvider::Unknown
    } else {
        detect_provider(remote_url.trim())
    };

    Ok(GitInfo {
        current_branch: branch_info.current_branch,
        branches: branch_info.branches,
        worktrees: branch_info.worktrees,
        git_provider,
    })
}

/// Get git branch info using shell commands
pub async fn get_git_branch_info_shell(
    transport: &dyn GitTransport,
    work_dir: &str,
) -> Result<GitBranchInfo> {
    let head = transport
        .run_git(&["rev-parse", "--abbrev-ref", "HEAD"], work_dir)
        .await?;
    let current_branch = head.trim();
    let current_branch = if current_branch == "HEAD" {
        "HEAD (detached)"
    } else {
        current_branch
    };

    // 本地分支
    let local_output = transport
        .run_git(&["branch", "--format=%(refname:short)"], work_dir)
        .await?;
    let mut branches: Vec<String> = local_output
        .lines()
        .map(|l| l.trim().to_string())
        .filter(|l| !l.is_empty())
        .collect();

    // 远程跟踪分支，跳过 HEAD 引用和已存在本地分支的同名分支
    let remote_output = transport
        .run_git(&["branch", "-r", "--format=%(refname:short)"], work_dir)
        .await
        .unwrap_or_default();
    for line in remote_output.lines() {
        let name = line.trim();
        if name.is_empty() || name.ends_with("/HEAD") {
            continue;
        }
        // 提取远程名后的分支名，如 origin/feature/xxx -> feature/xxx
        let local_name = name.split('/').skip(1).collect::<Vec<&str>>().join("/");
        if !local_name.is_empty() && branches.contains(&local_name) {
            continue;
        }
        branches.push(name.to_string());
    }

    let worktrees = list_worktrees(transport, work_dir).await?;

    Ok(GitBranchInfo {
        current_branch: current_branch.to_string(),
        branches,
        worktrees,
    })
}

/// 查询仓库信息：本地可开 repo 时走 git2 快路径，否则回落 shell 实现。
///
/// `Ok(None)` = **这个目录不是 git 仓库** —— 那是一个合法答案，不是错误。
///
/// 用返回值而不是 `Err` 表达它，是因为调用方对它的处理与「查询失败」完全不同：
/// 不是仓库 ⇒ 项目保持 `git_info: null`（卡片不显示分支），**不记错误、不重试**；
/// 查询失败 ⇒ 才是需要暴露的异常。把它编码成错误（历史形态是 `AppError::Unknown`）
/// 会让「添加一个非 git 的远程目录」在控制台留下一条看起来像故障的红字。
///
/// 判据必须走 transport（`is_git_repo`），不能用宿主文件系统探测 —— 后者对 WSL / SSH
/// 路径必然误判（见 [`crate::common::git::transport::ensure_git_repo`]）。
pub async fn get_git_info(transport: &dyn GitTransport, work_dir: &str) -> Result<Option<GitInfo>> {
    if !transport.is_git_repo(work_dir).await {
        return Ok(None);
    }
    if let Some(repo) = transport.open_repo_async(work_dir).await {
        tokio::task::spawn_blocking(move || {
            let branch_info = crate::common::git::local::get_git_branch_info_from_repo(&repo)?;
            let git_provider = repo
                .find_remote("origin")
                .ok()
                .and_then(|r| r.url().map(|u| u.to_string()))
                .map(|u| detect_provider(&u))
                .unwrap_or(GitProvider::Unknown);
            Ok(GitInfo {
                current_branch: branch_info.current_branch,
                branches: branch_info.branches,
                worktrees: branch_info.worktrees,
                git_provider,
            })
        })
        .await
        .map_err(|e| anyhow::anyhow!("git info task join error: {e}"))?
        .map(Some)
    } else {
        get_git_info_shell(transport, work_dir).await.map(Some)
    }
}

/// Get git branch info. Uses git2 for local transports, shell fallback otherwise.
pub async fn get_git_branch_info(
    transport: &dyn GitTransport,
    work_dir: &str,
) -> Result<GitBranchInfo> {
    // 跨传输守卫：宿主文件系统探测对 WSL / SSH 路径必然误判（见 `ensure_git_repo`）。
    crate::common::git::transport::ensure_git_repo(transport, work_dir).await?;
    if let Some(repo) = transport.open_repo_async(work_dir).await {
        tokio::task::spawn_blocking(move || {
            crate::common::git::local::get_git_branch_info_from_repo(&repo)
        })
        .await
        .map_err(|e| anyhow::anyhow!("git branch info task join error: {e}"))?
    } else {
        get_git_branch_info_shell(transport, work_dir).await
    }
}
