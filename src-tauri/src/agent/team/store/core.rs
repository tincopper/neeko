//! `TeamStore` 门面、连接池与摘要上限（红线 4）。

use anyhow::Result;
use std::path::Path;

use crate::agent::team::types::TeamTask;
use crate::common::db::DbPool;

/// `TeamTask.summary` 的硬上限（字节）。红线 4：进度摘要会进团队事件通道，
/// 而通道载荷没有第二个闸门。
pub const SUMMARY_MAX_BYTES: usize = 4096;

/// 团队域 SQLite facade。
///
/// 与其它域一样**共享** `neeko.db` 的连接池（一个数据库文件一个池），不自己开池。
pub struct TeamStore {
    pub(super) pool: DbPool,
}

impl TeamStore {
    /// 包装共享池。
    ///
    /// **前置条件**：调用方必须已在这个池上跑过迁移链（`LibraryStore::with_pool`
    /// 通常就是那个入口）。否则每一条查询都会以 `no such table: team` 失败。
    #[must_use]
    pub const fn with_pool(pool: DbPool) -> Self {
        Self { pool }
    }

    /// 打开（或创建）一个团队库并跑完整迁移链。
    pub fn open(db_path: &Path) -> Result<Self> {
        let pool = crate::common::db::open_pool(db_path, 2)?;
        let mut conn = pool.get()?;
        crate::common::db::run_migrations(&mut conn)?;
        Ok(Self { pool })
    }

    /// 打开一个内存库并跑完整迁移链（测试夹具）。
    pub fn open_in_memory() -> Result<Self> {
        let pool = crate::common::db::open_memory_pool()?;
        let mut conn = pool.get()?;
        crate::common::db::run_migrations(&mut conn)?;
        Ok(Self { pool })
    }

    /// 共享池（供组合根证明注入的是同一个池）。
    #[must_use]
    pub const fn pool(&self) -> &DbPool {
        &self.pool
    }

    pub(super) fn conn(
        &self,
    ) -> Result<r2d2::PooledConnection<r2d2_sqlite::SqliteConnectionManager>> {
        Ok(self.pool.get()?)
    }
}

/// 把 `summary` 压到 [`SUMMARY_MAX_BYTES`]，返回 `(值, 是否截断)`。///
/// 截断点必须落在 UTF-8 字符边界上，否则写入的是非法 UTF-8，读回来会是乱码或
/// 直接解码失败（中文摘要按 3 字节/字，`4096 / 3 = 1365` 个字的边界几乎必然落在字符中间）。
#[must_use]
pub fn clamp_summary(summary: &str) -> (String, bool) {
    if summary.len() <= SUMMARY_MAX_BYTES {
        return (summary.to_owned(), false);
    }
    let mut end = SUMMARY_MAX_BYTES;
    while end > 0 && !summary.is_char_boundary(end) {
        end -= 1;
    }
    (summary[..end].to_owned(), true)
}

/// 返回 `summary` 已按红线 4 收敛后的**任务副本**（写入的最后一道兜底）。
///
/// 正常路径在 `manager::update_task` 的入口校验就拒了（R3：拒绝，不是截断）；这里是
/// 防线兜底。语义变化（2026-11-15）：**未发生截断时保留行上既有的 `summary_truncated`**
/// —— 老行（曾被静默截断）的标记不得被一次无关的重写无声洗掉，否则「摘要已截断」的
/// 提示会随重试 / 状态更新消失；发生截断则一律置 `true`。
#[must_use]
pub fn clamp_task_summary(task: &TeamTask) -> TeamTask {
    let mut out = task.clone();
    if let Some(summary) = &task.summary {
        let (clamped, truncated) = clamp_summary(summary);
        out.summary = Some(clamped);
        out.summary_truncated = truncated || task.summary_truncated;
    }
    out
}
