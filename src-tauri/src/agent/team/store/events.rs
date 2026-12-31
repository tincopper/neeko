//! 审计日志（`team_event`，只追加）。

use anyhow::Result;
use rusqlite::params;

use super::core::TeamStore;

/// 一条审计记录（`team_event` 行）。
///
/// `kind` 是开集字符串而不是枚举：审计是调试与合规的载体，将来新增一种事件
/// 不应该要求一次迁移；关闭集在 [`crate::agent::team::manager`] 的常量里。
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct TeamEventRecord {
    /// 自增主键（`append_event` 之前为 `None` 风格：读出来才有值）。
    pub id: Option<i64>,
    /// 所属团队。
    pub team_id: String,
    /// 发生时间（epoch 毫秒）。
    pub at: i64,
    /// 触发者：成员 id 或 `"system"`。
    pub actor: String,
    /// 事件类别（`claim` / `force_done` / `reclaim` / `blocked` / `signal` …）。
    pub kind: String,
    /// 被操作对象（任务 id / 成员 id）。
    pub subject: Option<String>,
    /// 附加上下文（短文本或 JSON）。
    pub detail: Option<String>,
}

impl TeamStore {
    // ═══════════════════════════════════════════════════════════════════
    // team_event（审计日志，只追加）
    // ═══════════════════════════════════════════════════════════════════

    /// 追加一条审计记录，返回其自增 id。
    pub fn append_event(&self, event: &TeamEventRecord) -> Result<i64> {
        let conn = self.conn()?;
        conn.execute(
            "INSERT INTO team_event (team_id, at, actor, kind, subject, detail)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            params![
                event.team_id,
                event.at,
                event.actor,
                event.kind,
                event.subject,
                event.detail,
            ],
        )?;
        Ok(conn.last_insert_rowid())
    }

    /// 读一个团队的审计记录（按写入顺序）。
    pub fn list_events(&self, team_id: &str) -> Result<Vec<TeamEventRecord>> {
        let conn = self.conn()?;
        let mut stmt = conn.prepare(
            "SELECT id, team_id, at, actor, kind, subject, detail
             FROM team_event WHERE team_id = ?1 ORDER BY id",
        )?;
        let rows = stmt.query_map(params![team_id], |row| {
            Ok(TeamEventRecord {
                id: row.get(0)?,
                team_id: row.get(1)?,
                at: row.get(2)?,
                actor: row.get(3)?,
                kind: row.get(4)?,
                subject: row.get(5)?,
                detail: row.get(6)?,
            })
        })?;
        Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
    }

    /// 读**一个任务**的步骤轨迹（最新在前），支持按 `id` 游标向前翻页。
    ///
    /// # 为什么只按 `subject`
    ///
    /// 任务永远不是审计的 `actor`（actor 是成员或 `system`）。`member_events` 用
    /// `actor = ? OR subject = ?` 是因为「别人对我动手」那一列对**成员**成立；对任务不成立，
    /// 照抄只会多一个永不命中的条件，且在有人回填 `actor = <task id>` 的行时让任务轨迹里
    /// 冒出「任务自己干的事」这种不存在的语义。
    ///
    /// # 为什么游标是 `id` 而不是 offset
    ///
    /// 这张表**只追加**：翻页期间新事件会插在最前面，offset 分页会把已经看过的那几行重新
    /// 交回来（或把没看过的挤掉）。`id < before_id` 以「上一页最旧那条」为界，翻页期间
    /// 无论追加多少行，已经翻过的部分都是稳定的。
    ///
    /// # 多读一行判 `has_more`
    ///
    /// 与 [`Self::member_events`] 同一手法：`limit + 1` 的那一条只作为「还有更早的」证据，
    /// 不交给调用方 —— 额外一次 `COUNT(*)` 在只追加的大表上要扫全表。
    pub fn task_events(
        &self,
        team_id: &str,
        task_id: &str,
        before_id: Option<i64>,
        limit: usize,
    ) -> Result<(Vec<TeamEventRecord>, bool)> {
        let conn = self.conn()?;
        let over = i64::try_from(limit).unwrap_or(i64::MAX).saturating_add(1);
        let mut stmt = conn.prepare(
            "SELECT id, team_id, at, actor, kind, subject, detail
             FROM team_event
             WHERE team_id = ?1 AND subject = ?2 AND (?3 IS NULL OR id < ?3)
             ORDER BY id DESC LIMIT ?4",
        )?;
        let rows = stmt.query_map(params![team_id, task_id, before_id, over], |row| {
            Ok(TeamEventRecord {
                id: row.get(0)?,
                team_id: row.get(1)?,
                at: row.get(2)?,
                actor: row.get(3)?,
                kind: row.get(4)?,
                subject: row.get(5)?,
                detail: row.get(6)?,
            })
        })?;
        let mut events = rows.collect::<rusqlite::Result<Vec<_>>>()?;
        let has_more = events.len() > limit;
        events.truncate(limit);
        Ok((events, has_more))
    }

    /// 读**一名成员**的审计记录（最新在前），至多 `limit` 行；第二个返回值 = 是否还有更早的。
    ///
    /// # 为什么过滤条件是 `actor = ? OR subject = ?`
    ///
    /// 「与这个成员有关」有两个来源，缺一个就半边瞎：
    ///
    /// | 来源 | `actor` | `subject` | 例子 |
    /// | --- | --- | --- | --- |
    /// | 成员自己动手 | 成员 | 任务 / 成员 | `claim` / `update` / `signal` |
    /// | 别人对它动手 | **队长 / `system`** | **成员** | `close_member`（队长关了它）、`signal` 的陈旧 seq 判定 |
    ///
    /// 只按 `actor` 过滤会漏掉右边那一列 —— 而「队长把它关了」「它的信号被判为陈旧」
    /// 恰好是用户点开成员详情最想看到的那几句话。
    ///
    /// # 为什么 `LIMIT` 在 SQL 里，而不是读全量再截
    ///
    /// 事件表**只追加**：一个队跑久了会上万条（[`Self::list_events`] 的读法在「成员抽屉
    /// 每秒重取」面前不可用 —— 红线 4 的时间维度）。多读的那一行只为回答「还有更早的吗」，
    /// 于是 `truncated` 不需要额外的 `COUNT(*)` 查询。
    ///
    /// # 顺序
    ///
    /// `id DESC`（最新在前）。`id` 是 `AUTOINCREMENT`，写入顺序即时间顺序；用 `at` 排序会
    /// 在同一毫秒内给出不稳定顺序，而抽屉每次重取都换一遍行序，用户会以为事件变了。
    pub fn member_events(
        &self,
        team_id: &str,
        member_id: &str,
        limit: usize,
    ) -> Result<(Vec<TeamEventRecord>, bool)> {
        let conn = self.conn()?;
        // 多读一行：`limit + 1` 的「多出来那条」就是 `truncated` 的证据。
        let over = i64::try_from(limit).unwrap_or(i64::MAX).saturating_add(1);
        let mut stmt = conn.prepare(
            "SELECT id, team_id, at, actor, kind, subject, detail
             FROM team_event
             WHERE team_id = ?1 AND (actor = ?2 OR subject = ?2)
             ORDER BY id DESC LIMIT ?3",
        )?;
        let rows = stmt.query_map(params![team_id, member_id, over], |row| {
            Ok(TeamEventRecord {
                id: row.get(0)?,
                team_id: row.get(1)?,
                at: row.get(2)?,
                actor: row.get(3)?,
                kind: row.get(4)?,
                subject: row.get(5)?,
                detail: row.get(6)?,
            })
        })?;
        let mut events = rows.collect::<rusqlite::Result<Vec<_>>>()?;
        let truncated = events.len() > limit;
        events.truncate(limit);
        Ok((events, truncated))
    }
}
