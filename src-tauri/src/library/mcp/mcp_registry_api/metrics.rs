//! GitHub stars 与包下载量指标抓取（无鉴权，失败静默降级为 `None`）。

use anyhow::{Context, Result};

use super::types::McpRegistryServerSummary;

/// Parse the GitHub owner/repo pair from a repository URL.
/// Supports `https://github.com/owner/repo` and `https://github.com/owner/repo/tree/...`.
#[must_use]
pub fn github_repo_from_url(url: &str) -> Option<(String, String)> {
    let rest = url
        .strip_prefix("https://github.com/")
        .or_else(|| url.strip_prefix("http://github.com/"))
        .or_else(|| url.strip_prefix("github.com/"))?;
    let mut segs = rest.split('/').filter(|s| !s.is_empty());
    let owner = segs.next()?;
    let repo = segs.next()?;
    if owner.is_empty() || repo.is_empty() {
        return None;
    }
    Some((owner.to_string(), repo.to_string()))
}

/// GitHub API URL for a repository (unauthenticated read; rate-limited ~60/hr).
#[must_use]
pub fn github_repo_api_url(owner: &str, repo: &str) -> String {
    format!("https://api.github.com/repos/{owner}/{repo}")
}

/// Fetch GitHub stars for a repository URL (unauthenticated, no auth header).
/// Returns `Ok(None)` on non-GitHub URL, rate-limit, or any network/parse failure.
pub fn fetch_github_stars(
    repository: &str,
    client: &reqwest::blocking::Client,
) -> Result<Option<u64>> {
    let Some((owner, repo)) = github_repo_from_url(repository) else {
        return Ok(None);
    };
    let url = github_repo_api_url(&owner, &repo);
    let resp = client
        .get(&url)
        .header("Accept", "application/vnd.github+json")
        .header("User-Agent", "neeko")
        .send()
        .context("Failed to fetch GitHub repo stats")?;
    if !resp.status().is_success() {
        // 403 = rate limited, 404 = not found — degrade silently.
        return Ok(None);
    }
    let json: serde_json::Value = resp
        .json()
        .context("Failed to parse GitHub repo response")?;
    Ok(json
        .get("stargazers_count")
        .and_then(|v| v.as_u64())
        .or_else(|| {
            json.get("stargazers_count")
                .and_then(|v| v.as_i64())
                .and_then(|v| u64::try_from(v).ok())
        }))
}

/// Build the downloads lookup URL for a package registry (npm/pypi).
#[must_use]
pub fn package_downloads_url(registry_type: &str, identifier: &str) -> Option<String> {
    match registry_type {
        // npm: last-month downloads from the public downloads API
        "npm" => Some(format!(
            "https://api.npmjs.org/downloads/point/last-month/{identifier}"
        )),
        // pypi: last-month downloads via pypistats
        "pypi" => Some(format!(
            "https://pypistats.org/api/packages/{identifier}/recent"
        )),
        _ => None,
    }
}

/// Fetch package downloads count for a registry type + identifier.
/// Returns `Ok(None)` for unsupported registries or any failure.
pub fn fetch_package_downloads(
    registry_type: &str,
    identifier: &str,
    client: &reqwest::blocking::Client,
) -> Result<Option<u64>> {
    let Some(url) = package_downloads_url(registry_type, identifier) else {
        return Ok(None);
    };
    let resp = client
        .get(&url)
        .header("User-Agent", "neeko")
        .send()
        .context("Failed to fetch package downloads")?;
    if !resp.status().is_success() {
        return Ok(None);
    }
    let json: serde_json::Value = resp.json().context("Failed to parse package downloads")?;
    // npm: { downloads: <n> }; pypi: { data: { last_month: <n> } }
    let value = json
        .get("downloads")
        .or_else(|| json.get("data").and_then(|d| d.get("last_month")));
    Ok(value.and_then(|v| v.as_u64()))
}

/// Fetch both metrics (GitHub stars + package downloads) for a summary.
/// Network only — the caller is responsible for caching. Both degrade to `None`.
#[must_use]
pub fn fetch_server_metrics(
    summary: &McpRegistryServerSummary,
    client: &reqwest::blocking::Client,
) -> (Option<u64>, Option<u64>) {
    let stars = summary
        .repository
        .as_deref()
        .and_then(|repo| fetch_github_stars(repo, client).ok().flatten());
    let downloads = summary
        .package_keys
        .first()
        .and_then(|(rt, id)| fetch_package_downloads(rt, id, client).ok().flatten());
    (stars, downloads)
}
