//! MCP Registry 市场命令（搜索 / 详情）。

use serde::{Deserialize, Serialize};
use std::sync::Arc;
use tauri::State;

use crate::common::runtime::run_blocking_result;
use crate::library::LibraryStore;
use crate::AppError;

/// MCP Registry search result returned to the frontend.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct McpRegistrySearchDto {
    /// Matching servers for the current page.
    pub servers: Vec<crate::library::mcp::mcp_registry_api::McpRegistryServerSummary>,
    /// Next pagination cursor when more pages exist.
    pub next_cursor: Option<String>,
}

/// Per-server metrics cache entry (GitHub stars + package downloads).
#[derive(Debug, Clone, Serialize, Deserialize)]
struct McpRegistryMetricsCache {
    stars: Option<u64>,
    downloads: Option<u64>,
}

/// Search the MCP Registry marketplace (cached 5 minutes).
#[tauri::command]
pub async fn search_mcp_registry_cmd(
    query: String,
    limit: Option<usize>,
    cursor: Option<String>,
    store: State<'_, Arc<LibraryStore>>,
) -> Result<McpRegistrySearchDto, AppError> {
    let store = store.inner().clone();
    let store_for_search = store.clone();
    let limit = limit.unwrap_or(20);
    let cache_key = format!(
        "mcp_registry_search_{}_{}_{}",
        query,
        limit,
        cursor.clone().unwrap_or_default()
    );

    // Try cache first (5 minute TTL)
    if let Ok(Some(cached)) = store.get_cache(&cache_key, 300) {
        if let Ok(dto) = serde_json::from_str::<McpRegistrySearchDto>(&cached) {
            return Ok(dto);
        }
    }

    let (servers, next_cursor) = run_blocking_result(move || {
        let proxy_url = store_for_search.get_setting("proxy_url").ok().flatten();
        crate::library::mcp::mcp_registry_api::search_registry(
            &query,
            limit,
            cursor.as_deref(),
            proxy_url.as_deref(),
        )
        .map_err(AppError::from)
    })
    .await?;

    const METRICS_CONCURRENCY: usize = 8;
    let store_for_metrics = store.clone();
    let servers = run_blocking_result(move || {
        let proxy_url = store_for_metrics.get_setting("proxy_url").ok().flatten();
        let client = crate::library::mcp::mcp_registry_api::build_http_client(proxy_url.as_deref())
            .map_err(AppError::from)?;
        let mut enriched = servers;
        for chunk in enriched.chunks_mut(METRICS_CONCURRENCY) {
            std::thread::scope(|scope| {
                for s in chunk {
                    scope.spawn(|| {
                        let mkey = format!("mcp_registry_metrics_{}", s.name);
                        if let Ok(Some(cached)) = store_for_metrics.get_cache(&mkey, 3600) {
                            if let Ok(m) = serde_json::from_str::<McpRegistryMetricsCache>(&cached)
                            {
                                s.stars = m.stars;
                                s.downloads = m.downloads;
                                return;
                            }
                        }
                        let (stars, downloads) =
                            crate::library::mcp::mcp_registry_api::fetch_server_metrics(s, &client);
                        s.stars = stars;
                        s.downloads = downloads;
                        if let Ok(json) =
                            serde_json::to_string(&McpRegistryMetricsCache { stars, downloads })
                        {
                            let _ = store_for_metrics.set_cache(&mkey, &json);
                        }
                    });
                }
            });
        }
        Ok::<_, AppError>(enriched)
    })
    .await?;

    let dto = McpRegistrySearchDto {
        servers,
        next_cursor,
    };

    if let Ok(json) = serde_json::to_string(&dto) {
        let _ = store.set_cache(&cache_key, &json);
    }

    Ok(dto)
}

/// Fetch a single MCP Registry server's full detail.
#[tauri::command]
pub async fn fetch_mcp_registry_server_cmd(
    name: String,
    store: State<'_, Arc<LibraryStore>>,
) -> Result<crate::library::mcp::mcp_registry_api::McpRegistryServerDetail, AppError> {
    let store = store.inner().clone();
    let store_for_fetch = store.clone();
    let cache_key = format!("mcp_registry_server_{}", name);

    if let Ok(Some(cached)) = store.get_cache(&cache_key, 300) {
        if let Ok(detail) = serde_json::from_str::<
            crate::library::mcp::mcp_registry_api::McpRegistryServerDetail,
        >(&cached)
        {
            return Ok(detail);
        }
    }

    let detail = run_blocking_result(move || {
        let proxy_url = store_for_fetch.get_setting("proxy_url").ok().flatten();
        crate::library::mcp::mcp_registry_api::fetch_server(&name, proxy_url.as_deref())
            .map_err(AppError::from)
    })
    .await?;

    if let Ok(json) = serde_json::to_string(&detail) {
        let _ = store.set_cache(&cache_key, &json);
    }

    Ok(detail)
}
