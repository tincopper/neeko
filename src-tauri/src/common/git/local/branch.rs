#![allow(unused_imports, missing_docs)]
use crate::common::git::local::worktree::get_worktrees;
use crate::project::types::GitBranchInfo;
use anyhow::Result;
use git2::Repository;

/// 内部版本：接受已打开的 &Repository，避免重复 open。
///
/// # 去重规则不在这里
///
/// 「本地 + 远程跟踪分支怎么合并去重」的**唯一实现**是
/// [`crate::common::git::parsers::layout::merge_branch_lists`]：本函数与 shell 侧
/// （`operations/info.rs` 的脚本路径）都调它。改造前两边各写一份逐字相同的循环 ——
/// 同一个 `origin/x → x` 去重规则维护两遍，改一处必漏另一处。
///
/// 当前分支的 detached 归一同样走
/// [`crate::common::git::parsers::branch_name::normalize_current_branch`]。
pub fn get_git_branch_info_from_repo(repo: &Repository) -> Result<GitBranchInfo> {
    let current_branch = current_branch_from_repo(repo);

    let mut local: Vec<String> = Vec::new();
    for (branch, _) in repo.branches(Some(git2::BranchType::Local))?.flatten() {
        if let Some(name) = branch.name()? {
            local.push(name.to_string());
        }
    }

    let mut remote: Vec<String> = Vec::new();
    if let Ok(remote_branches) = repo.branches(Some(git2::BranchType::Remote)) {
        for (branch, _) in remote_branches.flatten() {
            if let Some(name) = branch.name()? {
                remote.push(name.to_string());
            }
        }
    }

    Ok(GitBranchInfo {
        current_branch,
        branches: crate::common::git::parsers::layout::merge_branch_lists(&local, &remote),
        worktrees: get_worktrees(repo),
    })
}

/// 从已打开的仓库读当前分支（detached 归一与全仓唯一出口一致）。
pub(crate) fn current_branch_from_repo(repo: &Repository) -> String {
    let raw = match repo.head() {
        Ok(head) if head.is_branch() => head.shorthand().unwrap_or("HEAD").to_string(),
        // detached（含 unborn 之外的畸形形态）：交给归一函数决定对外字符串。
        _ => "(detached)".to_string(),
    };
    crate::common::git::parsers::branch_name::normalize_current_branch(&raw)
}
