//! Transport-facing log queries: filtered/paginated history, ref tree, filter options and
//! containing branches.

use std::collections::HashSet;

use anyhow::Result;

use crate::common::git::operations::normalize_commit_hash;
use crate::common::git::parsers::parse_commit_log_output;
use crate::common::git::path_guard;
use crate::common::git::transport::{GitExecError, GitTransport};
use crate::common::types::{CommitLogFilterOptions, CommitLogPage, CommitLogQuery, GitRefTree};

use super::args::{
    as_refs, build_count_args, build_log_args, is_hex_search, normalize_revision, revision_or_head,
    single_commit_args, validate_query_inputs, REF_TREE_FORMAT,
};
use super::parse::{parse_commit_branches, parse_ref_tree};

const fn empty_page() -> CommitLogPage {
    CommitLogPage {
        commits: Vec::new(),
        total: 0,
        has_more: false,
    }
}

fn is_git_exit_code(err: &anyhow::Error, code: i32) -> bool {
    err.downcast_ref::<GitExecError>()
        .is_some_and(|e| e.exit_code == code)
}

fn is_no_commits_error(err: &anyhow::Error) -> bool {
    err.downcast_ref::<GitExecError>().is_some_and(|e| {
        e.stderr.contains("does not have any commits yet")
            || e.stderr.contains("bad default revision")
    })
}

async fn resolve_commit_hash(
    transport: &dyn GitTransport,
    work_dir: &str,
    search: &str,
) -> Option<String> {
    let spec = format!("{search}^{{commit}}");
    transport
        .run_git(
            &["rev-parse", "--verify", "--quiet", spec.as_str()],
            work_dir,
        )
        .await
        .ok()
        .map(|out| out.trim().to_string())
        .filter(|s| !s.is_empty())
}

async fn branch_set_contains(
    transport: &dyn GitTransport,
    work_dir: &str,
    hash: &str,
    remote: bool,
) -> Result<bool> {
    let flag = if remote { "-r" } else { "--list" };
    let output = transport
        .run_git(&["branch", flag, "--contains", hash], work_dir)
        .await?;
    Ok(output.lines().any(|line| !line.trim().is_empty()))
}

async fn is_reachable(
    transport: &dyn GitTransport,
    work_dir: &str,
    hash: &str,
    query: &CommitLogQuery,
) -> Result<bool> {
    match query.ref_scope.as_deref() {
        Some("all") => Ok(true),
        Some("local") => branch_set_contains(transport, work_dir, hash, false).await,
        Some("remote") => branch_set_contains(transport, work_dir, hash, true).await,
        _ => is_ancestor(transport, work_dir, hash, revision_or_head(query)).await,
    }
}

async fn is_ancestor(
    transport: &dyn GitTransport,
    work_dir: &str,
    hash: &str,
    revision: &str,
) -> Result<bool> {
    match transport
        .run_git(&["merge-base", "--is-ancestor", hash, revision], work_dir)
        .await
    {
        Ok(_) => Ok(true),
        Err(err) if is_git_exit_code(&err, 1) => Ok(false),
        Err(err) => Err(err),
    }
}

/// Filtered + paginated commit history with total count.
///
/// Hash-shaped `search` is resolved as a commit first (and checked against the revision
/// range); unresolved or non-hash searches fall back to fixed-string message grep.
/// All other filters are ignored for a resolved hash (single-commit result).
pub async fn query_commit_log(
    transport: &dyn GitTransport,
    work_dir: &str,
    query: &CommitLogQuery,
) -> Result<CommitLogPage> {
    let query = validate_query_inputs(query)?;
    if let Some(path) = query.path.as_deref() {
        path_guard::validate_repo_relative_path(&transport.exec_target(), work_dir, path)?;
    }

    if let Some(search) = query.search.as_deref() {
        if is_hex_search(search) {
            if let Some(hash) = resolve_commit_hash(transport, work_dir, search).await {
                if !is_reachable(transport, work_dir, &hash, &query).await? {
                    return Ok(empty_page());
                }
                let output = match transport
                    .run_git(&single_commit_args(&hash), work_dir)
                    .await
                {
                    Ok(output) => output,
                    Err(err) if is_no_commits_error(&err) => return Ok(empty_page()),
                    Err(err) => return Err(err),
                };
                let commits = parse_commit_log_output(&output);
                let total = commits.len();
                return Ok(CommitLogPage {
                    commits,
                    total,
                    has_more: false,
                });
            }
        }
    }

    let log_args = build_log_args(&query)?;
    let output = match transport.run_git(&as_refs(&log_args), work_dir).await {
        Ok(output) => output,
        Err(err) if is_no_commits_error(&err) => return Ok(empty_page()),
        Err(err) => return Err(err),
    };
    let commits = parse_commit_log_output(&output);
    let count_args = build_count_args(&query)?;
    let count_output = transport.run_git(&as_refs(&count_args), work_dir).await?;
    let total: usize = count_output.trim().parse().unwrap_or(0);
    let has_more = query.skip + commits.len() < total;
    Ok(CommitLogPage {
        commits,
        total,
        has_more,
    })
}

/// List local branches, remote-tracking branches and tags + the current branch name.
pub async fn get_git_ref_tree(transport: &dyn GitTransport, work_dir: &str) -> Result<GitRefTree> {
    let refs_output = transport
        .run_git(
            &[
                "for-each-ref",
                REF_TREE_FORMAT,
                "refs/heads",
                "refs/remotes",
                "refs/tags",
            ],
            work_dir,
        )
        .await?;
    let branch_output = transport
        .run_git(&["branch", "--show-current"], work_dir)
        .await?;
    Ok(parse_ref_tree(&refs_output, &branch_output))
}

async fn current_git_author(transport: &dyn GitTransport, work_dir: &str) -> Option<String> {
    for key in ["user.name", "user.email"] {
        if let Ok(output) = transport.run_git(&["config", "--get", key], work_dir).await {
            let value = output.trim();
            if !value.is_empty() {
                return Some(value.to_string());
            }
        }
    }
    None
}

async fn list_top_level_dirs(
    transport: &dyn GitTransport,
    work_dir: &str,
    revision: &str,
) -> Vec<String> {
    let output = match transport
        .run_git(&["ls-tree", "-d", "--name-only", revision], work_dir)
        .await
    {
        Ok(output) => output,
        Err(_) => return Vec::new(),
    };
    let mut seen = HashSet::new();
    let mut paths: Vec<String> = Vec::new();
    for line in output.lines() {
        let name = line.trim();
        if name.is_empty() {
            continue;
        }
        if seen.insert(name.to_string()) {
            paths.push(name.to_string());
        }
    }
    paths.sort();
    paths
}

/// Unique author list, current git user and top-level path options for the revision range.
pub async fn get_git_log_filter_options(
    transport: &dyn GitTransport,
    work_dir: &str,
    revision: Option<&str>,
) -> Result<CommitLogFilterOptions> {
    let revision = normalize_revision(&revision.map(str::to_string))?;
    let rev = revision.as_deref().unwrap_or("HEAD");
    let current_author = current_git_author(transport, work_dir).await;
    let paths = list_top_level_dirs(transport, work_dir, rev).await;
    let output = match transport
        .run_git(&["log", "--format=%an", rev], work_dir)
        .await
    {
        Ok(output) => output,
        Err(err) if is_no_commits_error(&err) => {
            return Ok(CommitLogFilterOptions {
                authors: Vec::new(),
                current_author,
                paths,
            });
        }
        Err(err) => return Err(err),
    };
    let mut seen = HashSet::new();
    let mut authors: Vec<String> = Vec::new();
    for line in output.lines() {
        let name = line.trim();
        if name.is_empty() {
            continue;
        }
        if seen.insert(name.to_string()) {
            authors.push(name.to_string());
        }
    }
    authors.sort();
    Ok(CommitLogFilterOptions {
        authors,
        current_author,
        paths,
    })
}

/// Branches (local + remote-tracking) containing the given commit.
pub async fn get_commit_branches(
    transport: &dyn GitTransport,
    work_dir: &str,
    commit_hash: &str,
) -> Result<Vec<String>> {
    let hash = normalize_commit_hash(commit_hash)?;
    let output = transport
        .run_git(
            &[
                "branch",
                "--all",
                "--contains",
                hash.as_str(),
                "--format=%(refname:short)",
            ],
            work_dir,
        )
        .await?;
    Ok(parse_commit_branches(&output))
}
