//! Git log panel query operations (filtered, paginated history + ref tree + authors +
//! containing branches).
//!
//! 所有 git 调用都经 [`GitTransport::run_git`]（参数数组，无 shell 拼接）：Local / WSL / SSH
//! 共用同一条路径（红线 1/2/15）。参数构建与解析抽成纯函数以便单测；命令层只做调度（红线 6）。

use std::collections::HashSet;

use anyhow::{bail, Result};

use crate::common::git::parsers::parse_commit_log_output;
use crate::common::git::path_guard;
use crate::common::git::transport::{GitExecError, GitTransport};
use crate::common::types::{
    CommitLogFilterOptions, CommitLogPage, CommitLogQuery, GitRefEntry, GitRefTree,
};

/// NUL-separated `git log` format matching [`parse_commit_log_output`].
pub(crate) const LOG_FORMAT: &str = "--format=%H%x00%h%x00%an%x00%aI%x00%s%x00%D%x00%P";

/// Upper bound for one page of commit history (IPC payload budget, 红线 4).
pub const MAX_LOG_PAGE_SIZE: usize = 100;

const REF_TREE_FORMAT: &str =
    "--format=%(refname)%00%(refname:short)%00%(objectname)%00%(upstream:short)";

fn empty_page() -> CommitLogPage {
    CommitLogPage {
        commits: Vec::new(),
        total: 0,
        has_more: false,
    }
}

fn has_control_chars(s: &str) -> bool {
    s.chars().any(char::is_control)
}

fn normalize_optional_text(value: &Option<String>, field: &str) -> Result<Option<String>> {
    let Some(raw) = value else { return Ok(None) };
    if has_control_chars(raw) {
        bail!("{field} contains control characters");
    }
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Ok(None);
    }
    Ok(Some(trimmed.to_string()))
}

fn normalize_ref_scope(value: &Option<String>) -> Result<Option<String>> {
    let Some(raw) = value else { return Ok(None) };
    if has_control_chars(raw) {
        bail!("ref_scope contains control characters");
    }
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Ok(None);
    }
    match trimmed {
        "all" | "local" | "remote" => Ok(Some(trimmed.to_string())),
        other => bail!("unsupported ref_scope `{other}`"),
    }
}

fn normalize_revision(value: &Option<String>) -> Result<Option<String>> {
    let Some(raw) = value else { return Ok(None) };
    if has_control_chars(raw) {
        bail!("revision contains control characters");
    }
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Ok(None);
    }
    if trimmed.starts_with('-') {
        bail!("revision must not start with '-'");
    }
    if trimmed.chars().any(|c| c.is_whitespace() || c.is_control()) {
        bail!("revision contains invalid characters");
    }
    Ok(Some(trimmed.to_string()))
}

/// Validate a commit-hash-like argument (no flags, no whitespace/control chars).
fn normalize_commit_hash(input: &str) -> Result<String> {
    if has_control_chars(input) {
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

/// Normalize + validate query inputs, clamping `limit` into `1..=MAX_LOG_PAGE_SIZE`.
///
/// Pure: no filesystem / git access. Canonical containment checks for `path` happen in
/// [`query_commit_log`] via [`path_guard::validate_repo_relative_path`].
pub fn validate_query_inputs(query: &CommitLogQuery) -> Result<CommitLogQuery> {
    let revision = normalize_revision(&query.revision)?;
    let ref_scope = normalize_ref_scope(&query.ref_scope)?;
    if ref_scope.is_some() && revision.is_some() {
        bail!("revision and ref_scope cannot be combined");
    }
    let search = normalize_optional_text(&query.search, "search")?;
    let author = normalize_optional_text(&query.author, "author")?;
    let since = normalize_optional_text(&query.since, "since")?;
    let until = normalize_optional_text(&query.until, "until")?;
    let path = match normalize_optional_text(&query.path, "path")? {
        Some(p) => {
            path_guard::lexical_repo_path_check(&p)?;
            Some(p)
        }
        None => None,
    };
    let limit = query.limit.clamp(1, MAX_LOG_PAGE_SIZE);
    Ok(CommitLogQuery {
        revision,
        ref_scope,
        search,
        author,
        since,
        until,
        path,
        skip: query.skip,
        limit,
    })
}

/// Whether a search string should be treated as a commit-hash lookup: 4-40 hex chars.
#[must_use]
pub fn is_hex_search(search: &str) -> bool {
    let trimmed = search.trim();
    (4..=40).contains(&trimmed.len()) && trimmed.chars().all(|c| c.is_ascii_hexdigit())
}

fn push_filter_args(args: &mut Vec<String>, query: &CommitLogQuery) {
    if let Some(search) = &query.search {
        args.push(format!("--grep={search}"));
        args.push("--fixed-strings".to_string());
        args.push("--regexp-ignore-case".to_string());
    }
    if let Some(author) = &query.author {
        args.push(format!("--author={author}"));
    }
    if let Some(since) = &query.since {
        args.push(format!("--since={since}"));
    }
    if let Some(until) = &query.until {
        args.push(format!("--until={until}"));
    }
}

fn revision_or_head(query: &CommitLogQuery) -> &str {
    query.revision.as_deref().unwrap_or("HEAD")
}

/// Append the revision selector: explicit revision (or `HEAD`), or a branch scope flag.
fn push_revision_selector(args: &mut Vec<String>, query: &CommitLogQuery) {
    match query.ref_scope.as_deref() {
        Some("all") => args.push("--all".to_string()),
        Some("local") => args.push("--branches".to_string()),
        Some("remote") => args.push("--remotes".to_string()),
        _ => args.push(revision_or_head(query).to_string()),
    }
}

/// Build `git log` arguments for a query. Pure; validates inputs.
pub fn build_log_args(query: &CommitLogQuery) -> Result<Vec<String>> {
    let query = validate_query_inputs(query)?;
    let mut args = vec![
        "log".to_string(),
        LOG_FORMAT.to_string(),
        "--decorate=full".to_string(),
        "--topo-order".to_string(),
    ];
    push_filter_args(&mut args, &query);
    args.push("-n".to_string());
    args.push(query.limit.to_string());
    if query.skip > 0 {
        args.push(format!("--skip={}", query.skip));
    }
    push_revision_selector(&mut args, &query);
    if let Some(path) = &query.path {
        args.push("--".to_string());
        args.push(path.clone());
    }
    Ok(args)
}

/// Build `git rev-list --count` arguments sharing the same filters as [`build_log_args`].
pub fn build_count_args(query: &CommitLogQuery) -> Result<Vec<String>> {
    let query = validate_query_inputs(query)?;
    let mut args = vec!["rev-list".to_string(), "--count".to_string()];
    push_filter_args(&mut args, &query);
    push_revision_selector(&mut args, &query);
    if let Some(path) = &query.path {
        args.push("--".to_string());
        args.push(path.clone());
    }
    Ok(args)
}

fn single_commit_args(hash: &str) -> [&str; 7] {
    [
        "log",
        LOG_FORMAT,
        "--decorate=full",
        "--topo-order",
        "-n",
        "1",
        hash,
    ]
}

fn as_refs(args: &[String]) -> Vec<&str> {
    args.iter().map(String::as_str).collect()
}

/// Parse `git for-each-ref` output + `git branch --show-current` output into a ref tree.
#[must_use]
pub fn parse_ref_tree(refs_output: &str, current_branch_output: &str) -> GitRefTree {
    let branch = current_branch_output.trim();
    let current_branch = if branch.is_empty() {
        None
    } else {
        Some(branch.to_string())
    };

    let mut locals = Vec::new();
    let mut remotes = Vec::new();
    let mut tags = Vec::new();
    for line in refs_output.lines() {
        let parts: Vec<&str> = line.split('\0').collect();
        if parts.len() < 3 {
            continue;
        }
        let (refname, short, hash) = (parts[0], parts[1].trim(), parts[2].trim());
        let upstream = parts
            .get(3)
            .map(|s| s.trim())
            .filter(|s| !s.is_empty())
            .map(str::to_string);
        if short.is_empty() {
            continue;
        }
        let Some(kind) = ref_kind_of(refname) else {
            continue;
        };
        if kind == "remote" && (refname.ends_with("/HEAD") || short == "HEAD") {
            // `refs/remotes/origin/HEAD` is a symbolic alias — showing it duplicates origin/main.
            // (`%(refname:short)` renders it as `origin`, so match on the full refname too.)
            continue;
        }
        let entry = GitRefEntry {
            name: short.to_string(),
            kind: kind.to_string(),
            target_hash: hash.to_string(),
            upstream,
        };
        match kind {
            "local" => locals.push(entry),
            "remote" => remotes.push(entry),
            _ => tags.push(entry),
        }
    }
    locals.sort_by(|a, b| a.name.cmp(&b.name));
    remotes.sort_by(|a, b| a.name.cmp(&b.name));
    tags.sort_by(|a, b| b.name.cmp(&a.name));
    GitRefTree {
        current_branch,
        locals,
        remotes,
        tags,
    }
}

fn ref_kind_of(refname: &str) -> Option<&'static str> {
    if refname.starts_with("refs/heads/") {
        Some("local")
    } else if refname.starts_with("refs/remotes/") {
        Some("remote")
    } else if refname.starts_with("refs/tags/") {
        Some("tag")
    } else {
        None
    }
}

/// Parse `git branch --all --contains` output: dedupe, drop `HEAD` / `*/HEAD` aliases.
#[must_use]
pub fn parse_commit_branches(output: &str) -> Vec<String> {
    let mut seen = HashSet::new();
    let mut branches: Vec<String> = Vec::new();
    for line in output.lines() {
        let name = line.trim();
        if name.is_empty() || name == "HEAD" || name.ends_with("/HEAD") {
            continue;
        }
        if seen.insert(name.to_string()) {
            branches.push(name.to_string());
        }
    }
    branches.sort();
    branches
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

#[cfg(test)]
mod tests;
