//! 技能记录、部署目标与技能标签的持久化。
//!
//! 三张表都由 [`super::core`] 的连接池驱动：`skills` 本体是库的核心实体，
//! 部署目标与标签是它的从属数据。

use anyhow::Result;
use std::collections::HashMap;

use super::core::LibraryStore;
use crate::library::skill::types::{SkillRecord, SkillTargetRecord};

impl LibraryStore {
    // ═══════════════════════════════════════════════════════════════════════
    // Skills CRUD
    // ═══════════════════════════════════════════════════════════════════════

    /// Insert a new skill record.
    pub fn insert_skill(&self, skill: &SkillRecord) -> Result<()> {
        let conn = self.conn()?;
        conn.execute(
            "INSERT INTO skills (id, name, description, source_type, source_ref, source_ref_resolved,
             source_subpath, source_branch, source_revision, remote_revision, central_path,
             content_hash, enabled, status, update_status, last_checked_at, last_check_error,
             created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19)",
            rusqlite::params![
                skill.id, skill.name, skill.description, skill.source_type, skill.source_ref,
                skill.source_ref_resolved, skill.source_subpath, skill.source_branch,
                skill.source_revision, skill.remote_revision, skill.central_path,
                skill.content_hash, skill.enabled, skill.status, skill.update_status,
                skill.last_checked_at, skill.last_check_error, skill.created_at, skill.updated_at,
            ],
        )?;
        Ok(())
    }

    /// Get all skill records ordered by name.
    pub fn get_all_skills(&self) -> Result<Vec<SkillRecord>> {
        let conn = self.conn()?;
        let mut stmt = conn.prepare(
            "SELECT id, name, description, source_type, source_ref, source_ref_resolved,
             source_subpath, source_branch, source_revision, remote_revision, central_path,
             content_hash, enabled, status, update_status, last_checked_at, last_check_error,
             created_at, updated_at FROM skills ORDER BY name",
        )?;
        let rows = stmt.query_map([], map_skill_row)?;
        Ok(rows.filter_map(|r| r.ok()).collect())
    }

    /// Get a skill by its ID.
    pub fn get_skill_by_id(&self, id: &str) -> Result<Option<SkillRecord>> {
        let conn = self.conn()?;
        let mut stmt = conn.prepare(
            "SELECT id, name, description, source_type, source_ref, source_ref_resolved,
             source_subpath, source_branch, source_revision, remote_revision, central_path,
             content_hash, enabled, status, update_status, last_checked_at, last_check_error,
             created_at, updated_at FROM skills WHERE id = ?1",
        )?;
        let mut rows = stmt.query_map(rusqlite::params![id], map_skill_row)?;
        Ok(rows.next().and_then(|r| r.ok()))
    }

    /// Update all fields of a skill record.
    pub fn update_skill(&self, skill: &SkillRecord) -> Result<()> {
        let conn = self.conn()?;
        let now = chrono::Utc::now().timestamp_millis();
        conn.execute(
            "UPDATE skills SET name = ?1, description = ?2, source_type = ?3, source_ref = ?4,
             source_ref_resolved = ?5, source_subpath = ?6, source_branch = ?7, source_revision = ?8,
             remote_revision = ?9, central_path = ?10, content_hash = ?11, enabled = ?12,
             status = ?13, update_status = ?14, last_checked_at = ?15, last_check_error = ?16,
             updated_at = ?17 WHERE id = ?18",
            rusqlite::params![
                skill.name, skill.description, skill.source_type, skill.source_ref,
                skill.source_ref_resolved, skill.source_subpath, skill.source_branch,
                skill.source_revision, skill.remote_revision, skill.central_path,
                skill.content_hash, skill.enabled, skill.status, skill.update_status,
                skill.last_checked_at, skill.last_check_error, now, skill.id,
            ],
        )?;
        Ok(())
    }

    /// Delete a skill and its associated targets and tags.
    pub fn delete_skill(&self, id: &str) -> Result<()> {
        self.delete_by_id("skills", id)
    }

    // ═══════════════════════════════════════════════════════════════════════
    // Skill Targets
    // ═══════════════════════════════════════════════════════════════════════

    /// Insert a skill target (deployment) record.
    pub fn insert_target(&self, target: &SkillTargetRecord) -> Result<()> {
        let conn = self.conn()?;
        conn.execute(
            "INSERT OR REPLACE INTO skill_targets (id, skill_id, tool, target_path, mode, status, synced_at, last_error)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
            rusqlite::params![
                target.id, target.skill_id, target.tool, target.target_path, target.mode,
                target.status, target.synced_at, target.last_error,
            ],
        )?;
        Ok(())
    }

    /// Get all target records for a skill.
    pub fn get_targets_for_skill(&self, skill_id: &str) -> Result<Vec<SkillTargetRecord>> {
        let conn = self.conn()?;
        let mut stmt = conn.prepare(
            "SELECT id, skill_id, tool, target_path, mode, status, synced_at, last_error
             FROM skill_targets WHERE skill_id = ?1",
        )?;
        let rows = stmt.query_map(rusqlite::params![skill_id], map_target_row)?;
        Ok(rows.filter_map(|r| r.ok()).collect())
    }

    /// Get all target records across all skills.
    pub fn get_all_targets(&self) -> Result<Vec<SkillTargetRecord>> {
        let conn = self.conn()?;
        let mut stmt = conn.prepare(
            "SELECT id, skill_id, tool, target_path, mode, status, synced_at, last_error FROM skill_targets",
        )?;
        let rows = stmt.query_map([], map_target_row)?;
        Ok(rows.filter_map(|r| r.ok()).collect())
    }

    /// Delete a target record by skill ID and tool key.
    pub fn delete_target(&self, skill_id: &str, tool: &str) -> Result<()> {
        let conn = self.conn()?;
        conn.execute(
            "DELETE FROM skill_targets WHERE skill_id = ?1 AND tool = ?2",
            rusqlite::params![skill_id, tool],
        )?;
        Ok(())
    }

    // ═══════════════════════════════════════════════════════════════════════
    // Skill Tags
    // ═══════════════════════════════════════════════════════════════════════

    /// Get all unique tag names across all skills.
    pub fn get_all_tags(&self) -> Result<Vec<String>> {
        let conn = self.conn()?;
        let mut stmt = conn.prepare("SELECT DISTINCT tag FROM skill_tags ORDER BY tag")?;
        let rows = stmt.query_map([], |row| row.get::<_, String>(0))?;
        Ok(rows.filter_map(|r| r.ok()).collect())
    }

    /// Set tags for a skill (replaces existing tags).
    pub fn set_tags_for_skill(&self, skill_id: &str, tags: &[String]) -> Result<()> {
        let conn = self.conn()?;
        conn.execute(
            "DELETE FROM skill_tags WHERE skill_id = ?1",
            rusqlite::params![skill_id],
        )?;
        for tag in tags {
            let trimmed = tag.trim();
            if !trimmed.is_empty() {
                conn.execute(
                    "INSERT OR IGNORE INTO skill_tags (skill_id, tag) VALUES (?1, ?2)",
                    rusqlite::params![skill_id, trimmed],
                )?;
            }
        }
        Ok(())
    }

    /// Get a map of skill ID to its list of tag names.
    pub fn get_tags_map(&self) -> Result<HashMap<String, Vec<String>>> {
        let conn = self.conn()?;
        let mut stmt = conn.prepare("SELECT skill_id, tag FROM skill_tags ORDER BY tag")?;
        let rows = stmt.query_map([], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })?;
        let mut map: HashMap<String, Vec<String>> = HashMap::new();
        for row in rows.filter_map(|r| r.ok()) {
            map.entry(row.0).or_default().push(row.1);
        }
        Ok(map)
    }
}

pub(super) fn map_skill_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<SkillRecord> {
    Ok(SkillRecord {
        id: row.get(0)?,
        name: row.get(1)?,
        description: row.get(2)?,
        source_type: row.get(3)?,
        source_ref: row.get(4)?,
        source_ref_resolved: row.get(5)?,
        source_subpath: row.get(6)?,
        source_branch: row.get(7)?,
        source_revision: row.get(8)?,
        remote_revision: row.get(9)?,
        central_path: row.get(10)?,
        content_hash: row.get(11)?,
        enabled: row.get::<_, i32>(12)? != 0,
        status: row.get(13)?,
        update_status: row.get(14)?,
        last_checked_at: row.get(15)?,
        last_check_error: row.get(16)?,
        created_at: row.get(17)?,
        updated_at: row.get(18)?,
    })
}

fn map_target_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<SkillTargetRecord> {
    Ok(SkillTargetRecord {
        id: row.get(0)?,
        skill_id: row.get(1)?,
        tool: row.get(2)?,
        target_path: row.get(3)?,
        mode: row.get(4)?,
        status: row.get(5)?,
        synced_at: row.get(6)?,
        last_error: row.get(7)?,
    })
}
