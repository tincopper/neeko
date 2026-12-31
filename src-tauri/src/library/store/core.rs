//! `LibraryStore` 门面：类型、连接池与连接检出。
//!
//! 本模块拥有 [`LibraryStore`] 的字段与唯一的连接入口 [`LibraryStore::conn`]；兄弟模块
//! （[`super::skills`] / [`super::tag_groups`] / [`super::prompts`] / [`super::mcp`] /
//! [`super::mcp_tag_groups`] / [`super::settings`]）经 `pub(super)` 访问它 —— 连接池只有一个家。

use anyhow::Result;
use std::path::Path;

use crate::common::db::DbPool;

/// Thread-safe facade over the library database.
///
/// Holds the shared pool rather than a single locked connection: a Mutex over
/// one connection serialises *reads* against writes, so a status poll waits
/// for an in-flight write to commit. Under WAL a separate reader sees a
/// consistent snapshot and never blocks. Writes still serialise — that is
/// SQLite's single-writer model, not something a pool can change.
pub struct LibraryStore {
    pool: DbPool,
}

impl LibraryStore {
    /// Open or create the library database at the given path.
    pub fn open(db_path: &Path) -> Result<Self> {
        let pool = crate::common::db::open_pool(db_path, 8)?;
        Self::with_pool(pool)
    }

    /// Open an in-memory library database (for testing).
    pub fn open_in_memory() -> Result<Self> {
        let pool = crate::common::db::open_memory_pool()?;
        Self::with_pool(pool)
    }

    /// Wrap an existing pool.
    ///
    /// The pool is created once at boot and shared with every other domain
    /// that needs `neeko.db`; two pools over the same file would mean two
    /// owners for the same handle and no bound on connection count.
    pub fn with_pool(pool: DbPool) -> Result<Self> {
        {
            let mut conn = pool.get()?;
            crate::common::db::run_migrations(&mut conn)?;
        }
        Ok(Self { pool })
    }

    /// Check out a connection from the pool.
    pub(super) fn conn(
        &self,
    ) -> Result<r2d2::PooledConnection<r2d2_sqlite::SqliteConnectionManager>> {
        Ok(self.pool.get()?)
    }

    /// Delete a row by `id` from a store table (`table` only comes from module constants).
    pub(super) fn delete_by_id(&self, table: &str, id: &str) -> Result<()> {
        let conn = self.conn()?;
        conn.execute(
            &format!("DELETE FROM {table} WHERE id = ?1"),
            rusqlite::params![id],
        )?;
        Ok(())
    }

    /// The shared pool, so other domains can use the same connections.
    ///
    /// Every domain that touches `neeko.db` must take its pool from here (or
    /// from the boot site that built it) — not open a second one.
    #[must_use]
    pub const fn pool(&self) -> &DbPool {
        &self.pool
    }
}
