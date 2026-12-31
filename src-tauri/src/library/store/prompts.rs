//! Prompt 记录与用法的持久化。
//!
//! Prompt 同时有全局作用域与项目作用域，斜杠命令按项目优先解析。

use anyhow::Result;

use super::core::LibraryStore;
use crate::library::skill::types::{PromptRecord, PromptVariableRecord};

impl LibraryStore {
    // ═══════════════════════════════════════════════════════════════════════
    // Prompts
    // ═══════════════════════════════════════════════════════════════════════

    /// Insert a new prompt.
    pub fn insert_prompt(&self, prompt: &PromptRecord) -> Result<()> {
        let conn = self.conn()?;
        let tags_json = serde_json::to_string(&prompt.tags).unwrap_or_else(|_| "[]".to_string());
        let variables_json =
            serde_json::to_string(&prompt.variables).unwrap_or_else(|_| "[]".to_string());
        conn.execute(
            "INSERT INTO prompts (id, name, description, content, slash, tags_json, scope, project_id,
             variables_json, kind, favorite, usage_count, last_used_at, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15)",
            rusqlite::params![
                prompt.id, prompt.name, prompt.description, prompt.content, prompt.slash,
                tags_json, prompt.scope, prompt.project_id, variables_json, prompt.kind,
                i32::from(prompt.favorite), prompt.usage_count, prompt.last_used_at,
                prompt.created_at, prompt.updated_at,
            ],
        )?;
        Ok(())
    }

    /// Get all prompts ordered by updated_at descending.
    pub fn get_all_prompts(&self) -> Result<Vec<PromptRecord>> {
        let conn = self.conn()?;
        let mut stmt = conn.prepare(
            "SELECT id, name, description, content, slash, tags_json, scope, project_id, variables_json,
             kind, favorite, usage_count, last_used_at, created_at, updated_at FROM prompts ORDER BY updated_at DESC",
        )?;
        let rows = stmt.query_map([], map_prompt_row)?;
        Ok(rows.filter_map(|r| r.ok()).collect())
    }

    /// Get a prompt by its ID.
    pub fn get_prompt_by_id(&self, id: &str) -> Result<Option<PromptRecord>> {
        let conn = self.conn()?;
        let mut stmt = conn.prepare(
            "SELECT id, name, description, content, slash, tags_json, scope, project_id, variables_json,
             kind, favorite, usage_count, last_used_at, created_at, updated_at FROM prompts WHERE id = ?1",
        )?;
        let mut rows = stmt.query_map(rusqlite::params![id], map_prompt_row)?;
        Ok(rows.next().and_then(|r| r.ok()))
    }

    /// Get a prompt by its slash command (project scope takes priority).
    pub fn get_prompt_by_slash(
        &self,
        slash: &str,
        project_id: Option<&str>,
    ) -> Result<Option<PromptRecord>> {
        let conn = self.conn()?;
        let mut stmt = conn.prepare(
            "SELECT id, name, description, content, slash, tags_json, scope, project_id, variables_json,
             kind, favorite, usage_count, last_used_at, created_at, updated_at FROM prompts
             WHERE slash = ?1 AND ((scope = 'project' AND project_id = ?2) OR scope = 'global')
             ORDER BY scope DESC",
        )?;
        let mut rows = stmt.query_map(rusqlite::params![slash, project_id], map_prompt_row)?;
        Ok(rows.next().and_then(|r| r.ok()))
    }

    /// Update all fields of a prompt.
    pub fn update_prompt(&self, prompt: &PromptRecord) -> Result<()> {
        let conn = self.conn()?;
        let now = chrono::Utc::now().timestamp_millis();
        let tags_json = serde_json::to_string(&prompt.tags).unwrap_or_else(|_| "[]".to_string());
        let variables_json =
            serde_json::to_string(&prompt.variables).unwrap_or_else(|_| "[]".to_string());
        conn.execute(
            "UPDATE prompts SET name = ?1, description = ?2, content = ?3, slash = ?4, tags_json = ?5,
             scope = ?6, project_id = ?7, variables_json = ?8, kind = ?9, favorite = ?10,
             usage_count = ?11, last_used_at = ?12, updated_at = ?13 WHERE id = ?14",
            rusqlite::params![
                prompt.name, prompt.description, prompt.content, prompt.slash, tags_json,
                prompt.scope, prompt.project_id, variables_json, prompt.kind, i32::from(prompt.favorite),
                prompt.usage_count, prompt.last_used_at, now, prompt.id,
            ],
        )?;
        Ok(())
    }

    /// Delete a prompt by ID.
    pub fn delete_prompt(&self, id: &str) -> Result<()> {
        self.delete_by_id("prompts", id)
    }

    /// Increment usage count and update last_used_at.
    pub fn record_prompt_usage(&self, id: &str) -> Result<()> {
        let conn = self.conn()?;
        let now = chrono::Utc::now().timestamp_millis();
        conn.execute(
            "UPDATE prompts SET usage_count = usage_count + 1, last_used_at = ?1, updated_at = ?1 WHERE id = ?2",
            rusqlite::params![now, id],
        )?;
        Ok(())
    }

    /// Get all unique tag names across all prompts.
    pub fn get_all_prompt_tags(&self) -> Result<Vec<String>> {
        let prompts = self.get_all_prompts()?;
        let mut tags = std::collections::BTreeSet::new();
        for p in &prompts {
            for t in &p.tags {
                let trimmed = t.trim();
                if !trimmed.is_empty() {
                    tags.insert(trimmed.to_string());
                }
            }
        }
        Ok(tags.into_iter().collect())
    }
}

fn map_prompt_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<PromptRecord> {
    let tags_json: String = row.get(5)?;
    let tags: Vec<String> = serde_json::from_str(&tags_json).unwrap_or_default();
    let variables_json: String = row.get(8)?;
    let variables: Vec<PromptVariableRecord> =
        serde_json::from_str(&variables_json).unwrap_or_default();
    Ok(PromptRecord {
        id: row.get(0)?,
        name: row.get(1)?,
        description: row.get(2)?,
        content: row.get(3)?,
        slash: row.get(4)?,
        tags,
        scope: row.get(6)?,
        project_id: row.get(7)?,
        variables,
        kind: row.get(9)?,
        favorite: row.get::<_, i32>(10)? != 0,
        usage_count: row.get(11)?,
        last_used_at: row.get(12)?,
        created_at: row.get(13)?,
        updated_at: row.get(14)?,
    })
}
