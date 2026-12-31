//! MCP 标签组、服务器映射、Agent 开关与项目绑定的持久化。
//!
//! MCP 标签组是服务器的**组织维度**：组内成员、成员在各 Agent 上的启停、
//! 以及把组绑到项目上，都落在同一组表里。与技能标签组同构的表操作复用
//! [`super::tag_groups`] 的共享 SQL。

use anyhow::Result;

use super::core::LibraryStore;
use super::tag_groups::{
    add_project_tag_group_to, get_all_project_tag_group_counts_from, get_project_tag_groups_from,
    remove_project_tag_group_from, reorder_tag_groups_in, set_project_tag_groups_in,
    update_tag_group_row, TagGroupTables,
};
use crate::library::mcp::types::McpTagGroupRecord;

impl LibraryStore {
    // ═══════════════════════════════════════════════════════════════════════
    // MCP Tag Groups
    // ═══════════════════════════════════════════════════════════════════════

    /// Insert a new MCP tag group.
    pub fn insert_mcp_tag_group(&self, group: &McpTagGroupRecord) -> Result<()> {
        let conn = self.conn()?;
        conn.execute(
            "INSERT INTO mcp_tag_groups (id, name, description, icon, sort_order, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            rusqlite::params![group.id, group.name, group.description, group.icon, group.sort_order, group.created_at, group.updated_at],
        )?;
        Ok(())
    }

    /// Get all MCP tag groups.
    pub fn get_all_mcp_tag_groups(&self) -> Result<Vec<McpTagGroupRecord>> {
        let conn = self.conn()?;
        let mut stmt = conn.prepare(
            "SELECT id, name, description, icon, sort_order, created_at, updated_at FROM mcp_tag_groups ORDER BY sort_order, created_at",
        )?;
        let rows = stmt.query_map([], map_mcp_tag_group_row)?;
        Ok(rows.filter_map(|r| r.ok()).collect())
    }

    /// Get an MCP tag group by ID.
    pub fn get_mcp_tag_group_by_id(&self, id: &str) -> Result<Option<McpTagGroupRecord>> {
        let conn = self.conn()?;
        let mut stmt = conn.prepare(
            "SELECT id, name, description, icon, sort_order, created_at, updated_at FROM mcp_tag_groups WHERE id = ?1",
        )?;
        let mut rows = stmt.query_map(rusqlite::params![id], map_mcp_tag_group_row)?;
        Ok(rows.next().and_then(|r| r.ok()))
    }

    /// Update an MCP tag group.
    pub fn update_mcp_tag_group(
        &self,
        id: &str,
        name: &str,
        description: Option<&str>,
        icon: Option<&str>,
    ) -> Result<()> {
        update_tag_group_row(self, TagGroupTables::Mcp, id, name, description, icon)
    }

    /// Delete an MCP tag group.
    pub fn delete_mcp_tag_group(&self, id: &str) -> Result<()> {
        self.delete_by_id("mcp_tag_groups", id)
    }

    /// Reorder MCP tag groups.
    pub fn reorder_mcp_tag_groups(&self, ids: &[String]) -> Result<()> {
        reorder_tag_groups_in(self, TagGroupTables::Mcp, ids)
    }

    /// Get server IDs for an MCP tag group.
    pub fn get_servers_for_mcp_tag_group(&self, tag_group_id: &str) -> Result<Vec<String>> {
        let conn = self.conn()?;
        let mut stmt =
            conn.prepare("SELECT server_id FROM mcp_tag_group_servers WHERE tag_group_id = ?1")?;
        let rows = stmt.query_map(rusqlite::params![tag_group_id], |row| {
            row.get::<_, String>(0)
        })?;
        Ok(rows.filter_map(|r| r.ok()).collect())
    }

    /// Add a server to an MCP tag group.
    pub fn add_server_to_mcp_tag_group(&self, tag_group_id: &str, server_id: &str) -> Result<()> {
        let conn = self.conn()?;
        let now = chrono::Utc::now().timestamp_millis();
        conn.execute(
            "INSERT OR IGNORE INTO mcp_tag_group_servers (tag_group_id, server_id, added_at) VALUES (?1, ?2, ?3)",
            rusqlite::params![tag_group_id, server_id, now],
        )?;
        Ok(())
    }

    /// Remove a server from an MCP tag group.
    pub fn remove_server_from_mcp_tag_group(
        &self,
        tag_group_id: &str,
        server_id: &str,
    ) -> Result<()> {
        let conn = self.conn()?;
        conn.execute(
            "DELETE FROM mcp_tag_group_servers WHERE tag_group_id = ?1 AND server_id = ?2",
            rusqlite::params![tag_group_id, server_id],
        )?;
        Ok(())
    }

    /// Set the enabled toggle for a server in a tag group for a specific agent.
    pub fn set_mcp_server_agent_toggle(
        &self,
        tag_group_id: &str,
        server_id: &str,
        agent_id: &str,
        enabled: bool,
    ) -> Result<()> {
        let conn = self.conn()?;
        let now = chrono::Utc::now().timestamp_millis();
        conn.execute(
            "INSERT INTO mcp_tag_group_server_agents (tag_group_id, server_id, agent_id, enabled, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5) ON CONFLICT(tag_group_id, server_id, agent_id)
             DO UPDATE SET enabled = excluded.enabled, updated_at = excluded.updated_at",
            rusqlite::params![tag_group_id, server_id, agent_id, enabled, now],
        )?;
        Ok(())
    }

    /// Insert a project MCP tag group binding.
    pub fn insert_project_mcp_tag_group(&self, project_id: &str, tag_group_id: &str) -> Result<()> {
        add_project_tag_group_to(self, TagGroupTables::Mcp, project_id, tag_group_id)
    }

    /// Delete a project MCP tag group binding.
    pub fn delete_project_mcp_tag_group(&self, project_id: &str, tag_group_id: &str) -> Result<()> {
        remove_project_tag_group_from(self, TagGroupTables::Mcp, project_id, tag_group_id)
    }

    /// Get all tag group IDs bound to a project.
    pub fn get_project_mcp_tag_groups(&self, project_id: &str) -> Result<Vec<String>> {
        get_project_tag_groups_from(self, TagGroupTables::Mcp, project_id)
    }

    /// Atomically replace all tag group bindings for a project.
    pub fn set_project_mcp_tag_groups(
        &self,
        project_id: &str,
        tag_group_ids: &[String],
    ) -> Result<()> {
        set_project_tag_groups_in(self, TagGroupTables::Mcp, project_id, tag_group_ids)
    }

    /// Get per-project MCP tag group counts.
    pub fn get_all_project_mcp_tag_group_counts(&self) -> Result<Vec<(String, i64)>> {
        get_all_project_tag_group_counts_from(self, TagGroupTables::Mcp)
    }

    /// Get all agent toggles for a server in a tag group.
    pub fn get_mcp_tag_group_agent_toggles(
        &self,
        tag_group_id: &str,
        server_id: &str,
    ) -> Result<Vec<(String, bool)>> {
        let conn = self.conn()?;
        let mut stmt = conn.prepare(
            "SELECT agent_id, enabled FROM mcp_tag_group_server_agents WHERE tag_group_id = ?1 AND server_id = ?2",
        )?;
        let rows = stmt.query_map(rusqlite::params![tag_group_id, server_id], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, i32>(1)? != 0))
        })?;
        Ok(rows.filter_map(|r| r.ok()).collect())
    }
}

fn map_mcp_tag_group_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<McpTagGroupRecord> {
    Ok(McpTagGroupRecord {
        id: row.get(0)?,
        name: row.get(1)?,
        description: row.get(2)?,
        icon: row.get(3)?,
        sort_order: row.get(4)?,
        created_at: row.get(5)?,
        updated_at: row.get(6)?,
    })
}
