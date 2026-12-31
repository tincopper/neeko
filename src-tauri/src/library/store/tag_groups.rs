//! 标签组、标签组-技能映射与项目-标签组绑定的持久化。
//!
//! 标签组是技能的**组织维度**：组内成员、组内工具的启停、以及把组绑到项目上，
//! 都落在同一组表里。技能与 MCP 两套标签组表结构同构，共享 SQL 收敛在本文件末。

use anyhow::Result;

use super::core::LibraryStore;
use super::skills::map_skill_row;
use crate::library::skill::types::{SkillRecord, TagGroupRecord};

/// 标签组表族：技能与 MCP 两套表结构同构，仅表名不同。
#[derive(Clone, Copy)]
pub(super) enum TagGroupTables {
    Skill,
    Mcp,
}

impl TagGroupTables {
    const fn groups(self) -> &'static str {
        match self {
            Self::Skill => "tag_groups",
            Self::Mcp => "mcp_tag_groups",
        }
    }

    const fn project_groups(self) -> &'static str {
        match self {
            Self::Skill => "project_tag_groups",
            Self::Mcp => "project_mcp_tag_groups",
        }
    }
}

impl LibraryStore {
    // ═══════════════════════════════════════════════════════════════════════
    // Tag Groups
    // ═══════════════════════════════════════════════════════════════════════

    /// Insert a new tag group.
    pub fn insert_tag_group(&self, tg: &TagGroupRecord) -> Result<()> {
        let conn = self.conn()?;
        conn.execute(
            "INSERT INTO tag_groups (id, name, description, icon, sort_order, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            rusqlite::params![tg.id, tg.name, tg.description, tg.icon, tg.sort_order, tg.created_at, tg.updated_at],
        )?;
        Ok(())
    }

    /// Get all tag groups ordered by sort_order and creation time.
    pub fn get_all_tag_groups(&self) -> Result<Vec<TagGroupRecord>> {
        let conn = self.conn()?;
        let mut stmt = conn.prepare(
            "SELECT id, name, description, icon, sort_order, created_at, updated_at
             FROM tag_groups ORDER BY sort_order, created_at",
        )?;
        let rows = stmt.query_map([], map_tag_group_row)?;
        Ok(rows.filter_map(|r| r.ok()).collect())
    }

    /// Update a tag group's name, description, and icon.
    pub fn update_tag_group(
        &self,
        id: &str,
        name: &str,
        description: Option<&str>,
        icon: Option<&str>,
    ) -> Result<()> {
        update_tag_group_row(self, TagGroupTables::Skill, id, name, description, icon)
    }

    /// Delete a tag group by ID.
    pub fn delete_tag_group(&self, id: &str) -> Result<()> {
        self.delete_by_id("tag_groups", id)
    }

    /// Reorder tag groups by providing a sorted list of IDs.
    pub fn reorder_tag_groups(&self, ids: &[String]) -> Result<()> {
        reorder_tag_groups_in(self, TagGroupTables::Skill, ids)
    }

    // TagGroup-Skill mapping

    /// Add a skill to a tag group.
    pub fn add_skill_to_tag_group(&self, tag_group_id: &str, skill_id: &str) -> Result<()> {
        let conn = self.conn()?;
        let now = chrono::Utc::now().timestamp_millis();
        conn.execute(
            "INSERT OR IGNORE INTO tag_group_skills (tag_group_id, skill_id, added_at) VALUES (?1, ?2, ?3)",
            rusqlite::params![tag_group_id, skill_id, now],
        )?;
        Ok(())
    }

    /// Remove a skill from a tag group.
    pub fn remove_skill_from_tag_group(&self, tag_group_id: &str, skill_id: &str) -> Result<()> {
        let conn = self.conn()?;
        conn.execute(
            "DELETE FROM tag_group_skills WHERE tag_group_id = ?1 AND skill_id = ?2",
            rusqlite::params![tag_group_id, skill_id],
        )?;
        Ok(())
    }

    /// Get all skills belonging to a tag group.
    pub fn get_skills_for_tag_group(&self, tag_group_id: &str) -> Result<Vec<SkillRecord>> {
        let conn = self.conn()?;
        let mut stmt = conn.prepare(
            "SELECT s.id, s.name, s.description, s.source_type, s.source_ref, s.source_ref_resolved,
             s.source_subpath, s.source_branch, s.source_revision, s.remote_revision, s.central_path,
             s.content_hash, s.enabled, s.status, s.update_status, s.last_checked_at, s.last_check_error,
             s.created_at, s.updated_at FROM skills s INNER JOIN tag_group_skills tgs ON s.id = tgs.skill_id
             WHERE tgs.tag_group_id = ?1 ORDER BY tgs.sort_order, s.name",
        )?;
        let rows = stmt.query_map(rusqlite::params![tag_group_id], map_skill_row)?;
        Ok(rows.filter_map(|r| r.ok()).collect())
    }

    /// Count enabled skills in a tag group.
    pub fn count_skills_for_tag_group(&self, tag_group_id: &str) -> Result<i64> {
        let conn = self.conn()?;
        let count: i64 = conn.query_row(
            "SELECT COUNT(*) FROM tag_group_skills tgs INNER JOIN skills s ON s.id = tgs.skill_id
             WHERE tgs.tag_group_id = ?1 AND s.enabled = 1",
            rusqlite::params![tag_group_id],
            |row| row.get(0),
        )?;
        Ok(count)
    }

    /// Enable or disable a tool for a skill in a tag group.
    pub fn set_tag_group_skill_tool_enabled(
        &self,
        tag_group_id: &str,
        skill_id: &str,
        tool: &str,
        enabled: bool,
    ) -> Result<()> {
        let conn = self.conn()?;
        let now = chrono::Utc::now().timestamp_millis();
        conn.execute(
            "INSERT INTO tag_group_skill_tools (tag_group_id, skill_id, tool, enabled, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5) ON CONFLICT(tag_group_id, skill_id, tool)
             DO UPDATE SET enabled = excluded.enabled, updated_at = excluded.updated_at",
            rusqlite::params![tag_group_id, skill_id, tool, enabled, now],
        )?;
        Ok(())
    }

    // Project-TagGroup binding

    /// Set the tag groups bound to a project (replaces existing).
    pub fn set_project_tag_groups(&self, project_id: &str, tag_group_ids: &[String]) -> Result<()> {
        set_project_tag_groups_in(self, TagGroupTables::Skill, project_id, tag_group_ids)
    }

    /// Get tag group IDs bound to a project.
    pub fn get_project_tag_groups(&self, project_id: &str) -> Result<Vec<String>> {
        get_project_tag_groups_from(self, TagGroupTables::Skill, project_id)
    }

    /// Get total skill counts for all projects that have tag group bindings.
    pub fn get_all_project_skill_counts(&self) -> Result<Vec<(String, i64)>> {
        let conn = self.conn()?;
        let mut stmt = conn.prepare(
            "SELECT ptg.project_id, COUNT(*) FROM project_tag_groups ptg INNER JOIN tag_group_skills tgs
             ON ptg.tag_group_id = tgs.tag_group_id GROUP BY ptg.project_id",
        )?;
        let rows = stmt.query_map([], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?))
        })?;
        Ok(rows.filter_map(|r| r.ok()).collect())
    }

    /// Add a tag group binding to a project.
    pub fn add_project_tag_group(&self, project_id: &str, tag_group_id: &str) -> Result<()> {
        add_project_tag_group_to(self, TagGroupTables::Skill, project_id, tag_group_id)
    }

    /// Remove a tag group binding from a project.
    pub fn remove_project_tag_group(&self, project_id: &str, tag_group_id: &str) -> Result<()> {
        remove_project_tag_group_from(self, TagGroupTables::Skill, project_id, tag_group_id)
    }

    /// Get all project tag group counts.
    pub fn get_all_project_tag_group_counts(&self) -> Result<Vec<(String, i64)>> {
        get_all_project_tag_group_counts_from(self, TagGroupTables::Skill)
    }
}

fn map_tag_group_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<TagGroupRecord> {
    Ok(TagGroupRecord {
        id: row.get(0)?,
        name: row.get(1)?,
        description: row.get(2)?,
        icon: row.get(3)?,
        sort_order: row.get(4)?,
        created_at: row.get(5)?,
        updated_at: row.get(6)?,
    })
}

/// 标签组表族的共享 SQL（表名只来自 [`TagGroupTables`]，不接受外部输入）。
pub(super) fn update_tag_group_row(
    store: &LibraryStore,
    tables: TagGroupTables,
    id: &str,
    name: &str,
    description: Option<&str>,
    icon: Option<&str>,
) -> Result<()> {
    let conn = store.conn()?;
    let now = chrono::Utc::now().timestamp_millis();
    conn.execute(
        &format!(
            "UPDATE {} SET name = ?1, description = ?2, icon = ?3, updated_at = ?4 WHERE id = ?5",
            tables.groups()
        ),
        rusqlite::params![name, description, icon, now, id],
    )?;
    Ok(())
}

pub(super) fn reorder_tag_groups_in(
    store: &LibraryStore,
    tables: TagGroupTables,
    ids: &[String],
) -> Result<()> {
    let conn = store.conn()?;
    let tx = conn.unchecked_transaction()?;
    let sql = format!(
        "UPDATE {} SET sort_order = ?1 WHERE id = ?2",
        tables.groups()
    );
    for (i, id) in ids.iter().enumerate() {
        tx.execute(&sql, rusqlite::params![i32::try_from(i)?, id])?;
    }
    tx.commit()?;
    Ok(())
}

pub(super) fn set_project_tag_groups_in(
    store: &LibraryStore,
    tables: TagGroupTables,
    project_id: &str,
    tag_group_ids: &[String],
) -> Result<()> {
    let conn = store.conn()?;
    let tx = conn.unchecked_transaction()?;
    let table = tables.project_groups();
    tx.execute(
        &format!("DELETE FROM {table} WHERE project_id = ?1"),
        rusqlite::params![project_id],
    )?;
    let insert = format!(
        "INSERT OR IGNORE INTO {table} (project_id, tag_group_id, added_at) VALUES (?1, ?2, ?3)"
    );
    for tg_id in tag_group_ids {
        tx.execute(
            &insert,
            rusqlite::params![project_id, tg_id, chrono::Utc::now().timestamp_millis()],
        )?;
    }
    tx.commit()?;
    Ok(())
}

pub(super) fn get_project_tag_groups_from(
    store: &LibraryStore,
    tables: TagGroupTables,
    project_id: &str,
) -> Result<Vec<String>> {
    let conn = store.conn()?;
    let mut stmt = conn.prepare(&format!(
        "SELECT tag_group_id FROM {} WHERE project_id = ?1",
        tables.project_groups()
    ))?;
    let rows = stmt.query_map(rusqlite::params![project_id], |row| row.get::<_, String>(0))?;
    Ok(rows.filter_map(|r| r.ok()).collect())
}

pub(super) fn add_project_tag_group_to(
    store: &LibraryStore,
    tables: TagGroupTables,
    project_id: &str,
    tag_group_id: &str,
) -> Result<()> {
    let conn = store.conn()?;
    conn.execute(
        &format!(
            "INSERT OR IGNORE INTO {} (project_id, tag_group_id, added_at) VALUES (?1, ?2, ?3)",
            tables.project_groups()
        ),
        rusqlite::params![
            project_id,
            tag_group_id,
            chrono::Utc::now().timestamp_millis()
        ],
    )?;
    Ok(())
}

pub(super) fn remove_project_tag_group_from(
    store: &LibraryStore,
    tables: TagGroupTables,
    project_id: &str,
    tag_group_id: &str,
) -> Result<()> {
    let conn = store.conn()?;
    conn.execute(
        &format!(
            "DELETE FROM {} WHERE project_id = ?1 AND tag_group_id = ?2",
            tables.project_groups()
        ),
        rusqlite::params![project_id, tag_group_id],
    )?;
    Ok(())
}

pub(super) fn get_all_project_tag_group_counts_from(
    store: &LibraryStore,
    tables: TagGroupTables,
) -> Result<Vec<(String, i64)>> {
    let conn = store.conn()?;
    let mut stmt = conn.prepare(&format!(
        "SELECT project_id, COUNT(*) FROM {} GROUP BY project_id",
        tables.project_groups()
    ))?;
    let rows = stmt.query_map([], |row| {
        Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?))
    })?;
    Ok(rows.filter_map(|r| r.ok()).collect())
}
