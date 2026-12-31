//! 设置项与 skills.sh 缓存的持久化。

use anyhow::Result;

use super::core::LibraryStore;

impl LibraryStore {
    // ═══════════════════════════════════════════════════════════════════════
    // Settings & Cache
    // ═══════════════════════════════════════════════════════════════════════

    /// Get a setting value by key.
    pub fn get_setting(&self, key: &str) -> Result<Option<String>> {
        let conn = self.conn()?;
        let mut stmt = conn.prepare("SELECT value FROM settings WHERE key = ?1")?;
        let mut rows = stmt.query_map(rusqlite::params![key], |row| row.get::<_, String>(0))?;
        Ok(rows.next().and_then(|r| r.ok()))
    }

    /// Set a setting value.
    pub fn set_setting(&self, key: &str, value: &str) -> Result<()> {
        let conn = self.conn()?;
        conn.execute(
            "INSERT INTO settings (key, value) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            rusqlite::params![key, value],
        )?;
        Ok(())
    }

    /// Get cached data by key if within TTL.
    pub fn get_cache(&self, key: &str, ttl_secs: i64) -> Result<Option<String>> {
        let conn = self.conn()?;
        let mut stmt =
            conn.prepare("SELECT data, fetched_at FROM skillssh_cache WHERE cache_key = ?1")?;
        let mut rows = stmt.query_map(rusqlite::params![key], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?))
        })?;
        if let Some(row) = rows.next() {
            let (data, fetched_at) = row?;
            let now = chrono::Utc::now().timestamp_millis();
            let age_secs = (now - fetched_at) / 1000;
            if age_secs < ttl_secs {
                return Ok(Some(data));
            }
        }
        Ok(None)
    }

    /// Cache data with a key.
    pub fn set_cache(&self, key: &str, data: &str) -> Result<()> {
        let conn = self.conn()?;
        let now = chrono::Utc::now().timestamp_millis();
        conn.execute(
            "INSERT INTO skillssh_cache (cache_key, data, fetched_at) VALUES (?1, ?2, ?3)
             ON CONFLICT(cache_key) DO UPDATE SET data = excluded.data, fetched_at = excluded.fetched_at",
            rusqlite::params![key, data, now],
        )?;
        Ok(())
    }
}
