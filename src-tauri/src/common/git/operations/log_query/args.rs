//! `git log` format constants, query input validation and argument builders.

use anyhow::{bail, Result};

use crate::common::git::path_guard;
use crate::common::types::CommitLogQuery;

/// NUL-separated `git log` format matching
/// [`parse_commit_log_output`](crate::common::git::parsers::parse_commit_log_output).
pub(crate) const LOG_FORMAT: &str = "--format=%H%x00%h%x00%an%x00%aI%x00%s%x00%D%x00%P";

/// Upper bound for one page of commit history (IPC payload budget, 红线 4).
pub const MAX_LOG_PAGE_SIZE: usize = 100;

pub(super) const REF_TREE_FORMAT: &str =
    "--format=%(refname)%00%(refname:short)%00%(objectname)%00%(upstream:short)";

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

pub(super) fn normalize_revision(value: &Option<String>) -> Result<Option<String>> {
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

/// Normalize + validate query inputs, clamping `limit` into `1..=MAX_LOG_PAGE_SIZE`.
///
/// Pure: no filesystem / git access. Canonical containment checks for `path` happen in
/// [`query_commit_log`](super::query::query_commit_log) via
/// [`path_guard::validate_repo_relative_path`].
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

pub(super) fn revision_or_head(query: &CommitLogQuery) -> &str {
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

pub(super) const fn single_commit_args(hash: &str) -> [&str; 7] {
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

pub(super) fn as_refs(args: &[String]) -> Vec<&str> {
    args.iter().map(String::as_str).collect()
}
