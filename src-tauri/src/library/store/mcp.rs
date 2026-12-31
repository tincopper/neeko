//! MCP 服务器记录与部署目标的持久化。
//!
//! 服务器本体（stdio / http 传输）与它部署到各 Agent 的落点都在这两张表里。

use anyhow::Result;

use super::core::LibraryStore;
use crate::library::mcp::types::McpServerTargetRecord;
use crate::library::skill::types::McpServerRecord;

impl LibraryStore {
    // ═══════════════════════════════════════════════════════════════════════
    // MCP Servers
    // ═══════════════════════════════════════════════════════════════════════

    /// Insert a new MCP server.
    pub fn insert_mcp_server(&self, server: &McpServerRecord) -> Result<()> {
        let conn = self.conn()?;
        let tags_json = serde_json::to_string(&server.tags).unwrap_or_else(|_| "[]".to_string());
        conn.execute(
            "INSERT INTO mcp_servers (id, name, description, command, url, args_json, env_json,
             transport, scope, project_id, source_registry, source_ref, tags_json, enabled,
             usage_count, last_used_at, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18)",
            rusqlite::params![
                server.id, server.name, server.description, server.command, server.url,
                server.args_json, server.env_json, server.transport, server.scope, server.project_id,
                server.source_registry, server.source_ref, tags_json,
                i32::from(server.enabled), server.usage_count, server.last_used_at,
                server.created_at, server.updated_at,
            ],
        )?;
        Ok(())
    }

    /// Get all MCP servers ordered by name.
    pub fn get_all_mcp_servers(&self) -> Result<Vec<McpServerRecord>> {
        let conn = self.conn()?;
        let mut stmt = conn.prepare(
            "SELECT id, name, description, command, url, args_json, env_json, transport, scope,
             project_id, source_registry, source_ref, tags_json, enabled, usage_count,
             last_used_at, created_at, updated_at FROM mcp_servers ORDER BY name",
        )?;
        let rows = stmt.query_map([], map_mcp_row)?;
        Ok(rows.filter_map(|r| r.ok()).collect())
    }

    /// Get an MCP server by its ID.
    pub fn get_mcp_server_by_id(&self, id: &str) -> Result<Option<McpServerRecord>> {
        let conn = self.conn()?;
        let mut stmt = conn.prepare(
            "SELECT id, name, description, command, url, args_json, env_json, transport, scope,
             project_id, source_registry, source_ref, tags_json, enabled, usage_count,
             last_used_at, created_at, updated_at FROM mcp_servers WHERE id = ?1",
        )?;
        let mut rows = stmt.query_map(rusqlite::params![id], map_mcp_row)?;
        Ok(rows.next().and_then(|r| r.ok()))
    }

    /// Update all fields of an MCP server.
    pub fn update_mcp_server(&self, server: &McpServerRecord) -> Result<()> {
        let conn = self.conn()?;
        let now = chrono::Utc::now().timestamp_millis();
        let tags_json = serde_json::to_string(&server.tags).unwrap_or_else(|_| "[]".to_string());
        conn.execute(
            "UPDATE mcp_servers SET name = ?1, description = ?2, command = ?3, url = ?4,
             args_json = ?5, env_json = ?6, transport = ?7, scope = ?8, project_id = ?9,
             source_registry = ?10, source_ref = ?11, tags_json = ?12, enabled = ?13,
             usage_count = ?14, last_used_at = ?15, updated_at = ?16 WHERE id = ?17",
            rusqlite::params![
                server.name,
                server.description,
                server.command,
                server.url,
                server.args_json,
                server.env_json,
                server.transport,
                server.scope,
                server.project_id,
                server.source_registry,
                server.source_ref,
                tags_json,
                i32::from(server.enabled),
                server.usage_count,
                server.last_used_at,
                now,
                server.id,
            ],
        )?;
        Ok(())
    }

    /// Delete an MCP server by ID.
    pub fn delete_mcp_server(&self, id: &str) -> Result<()> {
        self.delete_by_id("mcp_servers", id)
    }

    /// Get all deployment targets for a server.
    pub fn get_mcp_server_targets(&self, server_id: &str) -> Result<Vec<McpServerTargetRecord>> {
        let conn = self.conn()?;
        let mut stmt = conn.prepare(
            "SELECT id, server_id, agent_id, target_path, status, deployed_at, last_error FROM mcp_server_targets WHERE server_id = ?1",
        )?;
        let rows = stmt.query_map(rusqlite::params![server_id], map_mcp_server_target_row)?;
        Ok(rows.filter_map(|r| r.ok()).collect())
    }
}

fn map_mcp_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<McpServerRecord> {
    let tags_json: String = row.get(12)?;
    let tags: Vec<String> = serde_json::from_str(&tags_json).unwrap_or_default();
    Ok(McpServerRecord {
        id: row.get(0)?,
        name: row.get(1)?,
        description: row.get(2)?,
        command: row.get(3)?,
        url: row.get(4)?,
        args_json: row.get(5)?,
        env_json: row.get(6)?,
        transport: row.get(7)?,
        scope: row.get(8)?,
        project_id: row.get(9)?,
        source_registry: row.get(10)?,
        source_ref: row.get(11)?,
        tags,
        enabled: row.get::<_, i32>(13)? != 0,
        usage_count: row.get(14)?,
        last_used_at: row.get(15)?,
        created_at: row.get(16)?,
        updated_at: row.get(17)?,
    })
}

fn map_mcp_server_target_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<McpServerTargetRecord> {
    Ok(McpServerTargetRecord {
        id: row.get(0)?,
        server_id: row.get(1)?,
        agent_id: row.get(2)?,
        target_path: row.get(3)?,
        status: row.get(4)?,
        deployed_at: row.get(5)?,
        last_error: row.get(6)?,
    })
}
