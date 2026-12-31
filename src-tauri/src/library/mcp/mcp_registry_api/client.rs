//! Registry HTTP 客户端：搜索列表、按名称抓取详情并映射为摘要。

use anyhow::{bail, Context, Result};

use super::config::{derive_transports_json, generate_config};
use super::types::{
    last_segment, McpRegistryInput, McpRegistryServerDetail, McpRegistryServerSummary,
    RegistryEntry, RegistryEnvelope, ServerJson,
};

/// Base URL for the official MCP Registry v0.1 API.
const REGISTRY_BASE_URL: &str = "https://registry.modelcontextprotocol.io/v0.1/servers";
/// HTTP timeout for registry requests.
const REQUEST_TIMEOUT_SECS: u64 = 30;

/// Build a blocking HTTP client (reuses the skills.sh client builder).
pub fn build_http_client(proxy_url: Option<&str>) -> Result<reqwest::blocking::Client> {
    crate::library::skill::skillssh_api::build_http_client(proxy_url, REQUEST_TIMEOUT_SECS)
}

/// Search the registry for servers matching `query` (empty = all listings).
///
/// Returns the summary list plus the next pagination cursor when more pages exist.
pub fn search_registry(
    query: &str,
    limit: usize,
    cursor: Option<&str>,
    proxy_url: Option<&str>,
) -> Result<(Vec<McpRegistryServerSummary>, Option<String>)> {
    let client = build_http_client(proxy_url)?;
    let mut url = format!("{REGISTRY_BASE_URL}?version=latest&limit={limit}");
    if !query.is_empty() {
        url.push_str(&format!("&search={}", urlencoding::encode(query)));
    }
    if let Some(cursor) = cursor {
        url.push_str(&format!("&cursor={}", urlencoding::encode(cursor)));
    }

    let body = client
        .get(&url)
        .send()
        .context("Failed to fetch MCP registry listings")?
        .text()
        .context("Failed to read MCP registry response body")?;

    let envelope: RegistryEnvelope =
        serde_json::from_str(&body).context("Failed to parse MCP registry listings response")?;

    let summaries = envelope.servers.iter().map(summary_from_entry).collect();
    Ok((summaries, envelope.metadata.next_cursor))
}

/// Fetch a single server's full server.json by its registry name.
///
/// The registry has no direct lookup endpoint, so this searches by the exact
/// name and falls back to the last path segment when the exact search misses.
pub fn fetch_server(name: &str, proxy_url: Option<&str>) -> Result<McpRegistryServerDetail> {
    let client = build_http_client(proxy_url)?;

    let (json, raw) = match fetch_server_json(&client, name, name)? {
        Some(found) => found,
        None => {
            let fallback = name.rsplit('/').next().unwrap_or(name).to_string();
            if fallback == name {
                bail!("MCP registry server not found: {name}");
            }
            fetch_server_json(&client, &fallback, name)?
                .ok_or_else(|| anyhow::anyhow!("MCP registry server not found: {name}"))?
        }
    };

    let summary = summary_from_json(&json);
    let generated = generate_config(&raw).unwrap_or(None);
    Ok(McpRegistryServerDetail {
        summary,
        generated,
        raw,
    })
}

/// Search the registry and return the first server whose name equals `target`.
/// Preserves the raw JSON alongside the parsed struct for frontend fallback.
fn fetch_server_json(
    client: &reqwest::blocking::Client,
    query: &str,
    target: &str,
) -> Result<Option<(ServerJson, serde_json::Value)>> {
    let url = format!(
        "{REGISTRY_BASE_URL}?version=latest&search={}&limit=50",
        urlencoding::encode(query)
    );
    let body = client
        .get(&url)
        .send()
        .context("Failed to fetch MCP registry server")?
        .text()
        .context("Failed to read MCP registry server response")?;
    let envelope: RegistryEnvelope =
        serde_json::from_str(&body).context("Failed to parse MCP registry server response")?;
    Ok(envelope
        .servers
        .into_iter()
        .map(|entry| {
            let raw = serde_json::to_value(&entry.server).unwrap_or_default();
            (entry.server, raw)
        })
        .find(|(s, _)| s.name == target))
}

/// Build a display summary from a parsed server.json.
fn summary_from_json(json: &ServerJson) -> McpRegistryServerSummary {
    let name = json.name.clone();
    let title = json
        .title
        .clone()
        .filter(|t| !t.trim().is_empty())
        .unwrap_or_else(|| last_segment(&name));
    McpRegistryServerSummary {
        name,
        title,
        description: json.description.clone(),
        version: json.version.clone(),
        transports: derive_transports_json(json),
        repository: json.repository.as_ref().and_then(|r| r.url.clone()),
        stars: None,
        downloads: None,
        inputs: json
            .inputs
            .iter()
            .map(McpRegistryInput::from_json)
            .collect(),
        status: None,
        updated_at: None,
        package_keys: json
            .packages
            .iter()
            .filter_map(|p| {
                p.identifier
                    .clone()
                    .filter(|i| !i.trim().is_empty())
                    .map(|id| (p.registry_type.clone(), id))
            })
            .collect(),
    }
}

/// Build a display summary from a registry entry, carrying `_meta` lifecycle info.
fn summary_from_entry(entry: &RegistryEntry) -> McpRegistryServerSummary {
    let mut summary = summary_from_json(&entry.server);
    summary.status = entry.meta.official.status.clone();
    summary.updated_at = entry.meta.official.updated_at.clone();
    summary
}
