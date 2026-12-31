//! Pure parsers for `git for-each-ref` / `git branch --contains` output.

use std::collections::HashSet;

use crate::common::types::{GitRefEntry, GitRefTree};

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
