//! MCP Registry HTTP client: search/fetch server.json listings and generate
//! launch configuration templates.
//!
//! Registry API (read-only, no auth):
//!   GET https://registry.modelcontextprotocol.io/v0.1/servers
//!       ?version=latest&search=<q>&limit=<n>&cursor=<c>
//! Returns `{ servers: [{ server: {...server.json}, _meta: {...} }], metadata: { nextCursor, count } }`.
//!
//! Pure parsing functions (`generate_config`, `derive_transports`) are separated
//! from network functions so they can be unit-tested without a live registry.

mod client;
mod config;
mod metrics;
mod types;

#[cfg(test)]
mod tests;

pub use client::{build_http_client, fetch_server, search_registry};
pub use config::{derive_transports, generate_config};
pub use metrics::{
    fetch_github_stars, fetch_package_downloads, fetch_server_metrics, github_repo_api_url,
    github_repo_from_url, package_downloads_url,
};
pub use types::{
    McpRegistryEnvVar, McpRegistryGeneratedConfig, McpRegistryInput, McpRegistryServerDetail,
    McpRegistryServerSummary,
};
