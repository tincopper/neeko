//! 任务板：`team_task` 行的 CRUD 与队内序号水位线。

use anyhow::Result;
use rusqlite::params;

use crate::agent::team::types::{TaskRef, TeamTask};

use super::core::{clamp_task_summary, TeamStore};
use super::serialize::{map_task_row, text_of, SELECT_TASK};

impl TeamStore {
    // ═══════════════════════════════════════════════════════════════════
    // team_task
    // ═══════════════════════════════════════════════════════════════════

    /// 本队任务序号水位线：该队板上 `team_task.id` 里 `t{n}` 的最大 `n`（空板 = 0）。
    ///
    /// # 为什么是**本队板**的最大值（这是 v17 的裁决，撤销 v16 期的全局序号）
    ///
    /// 任务 id 是**队内**标识符：主键是 `(team_id, id)`，每个队的板都从 `t1` 开始编号
    /// （判据：`a_new_team_numbers_its_tasks_from_one`）。全局单调的旧做法当初唯一的理由
    /// 是避开「新队的 `t1` 撞别队的 `t1`」这个**单列主键**冲突 —— 复合主键把它消掉之后，
    /// 全局序号就只剩「id 不连续」这个代价（新队的第一件活可能叫 `t7`），而任务 id 是队长
    /// 与成员在**对话里互相指代**的东西，越简单越好。复盘见 `v16_to_v17`。
    ///
    /// # `GLOB` 与 `CAST` 都是承重的
    ///
    /// - `GLOB 't[0-9]*'` + `NOT GLOB '*[^0-9]*'` 挡住将来任何非 `t{n}` 的行：`CAST('x' AS
    ///   INTEGER)` 会得到 0 来静默污染水位线，而 `CAST('t1abc' AS INTEGER)` 得 **1** —— 后者
    ///   更坏，因为它看起来「差不多对」（判据：
    ///   `next_task_seq_ignores_rows_that_are_not_t_numbered`）；
    /// - `CAST(substr(id, 2) AS INTEGER)` 给**数值**序：字符串比较下 `max('t9') > 't10'`，
    ///   会算出 `t2`（判据：`next_task_seq_is_numeric_not_lexicographic`）。
    ///
    /// ## 返回的是「下一个 `n`」而不是「最大的 `n`」
    ///
    /// 名字里的 `next` 是**契约**：调用方只需要 `format!("t{seq}")`，不必再自己 `+1`
    /// （两个地方各加一次就会跳号，而跳号是静默的）。空板因此返回 `1`。
    ///
    /// 并发创任务时两个调用可能算出同一个 id，但那会让 `create_task` 报 `Conflict`
    /// （可见的重试），而不是静默覆盖别人的任务。
    pub fn next_task_seq(&self, team_id: &str) -> Result<u32> {
        let conn = self.conn()?;
        let max: i64 = conn.query_row(
            // 三个条件各挡一类行：
            // - `t` + 至少一位数字（GLOB 挡住 `task-9` / `x7` / `T5`）；
            // - `substr(id,2) <> ''`（挡住光秃秃的 `t`）；
            // - `substr(id,2)` 里**只有数字**（挡住 `t1abc` / `t2x`：`CAST('1abc' AS INTEGER)`
            //   得 1，于是一条手工 / 将来写错的 id 会把水位线钉在低位，新任务 id 反复重撞）。
            "SELECT coalesce(max(CAST(substr(id, 2) AS INTEGER)), 0)
               FROM team_task
              WHERE team_id = ?1
                AND id GLOB 't[0-9]*'
                AND substr(id, 2) <> ''
                AND substr(id, 2) NOT GLOB '*[^0-9]*'",
            params![team_id],
            |row| row.get(0),
        )?;
        // 超 `u32` 的 id 只可能来自手工插入的畸形行：退回 1（= 空板语义）而不是 panic。
        Ok(u32::try_from(max).unwrap_or(0).saturating_add(1))
    }

    /// 插入或覆盖一个任务。
    ///
    /// `summary` 在这里被压到 [`SUMMARY_MAX_BYTES`]（红线 4），截断结果回写到
    /// `summary_truncated` —— 注意它写的是**入参的副本**，调用方内存里的字符串不受影响。
    pub fn upsert_task(&self, task: &TeamTask) -> Result<()> {
        let task = &clamp_task_summary(task);
        let conn = self.conn()?;
        conn.execute(
            "INSERT INTO team_task (id, team_id, title, body, state, owner, workspace,
             depends_on, claimed_at, lease_ttl, summary, summary_truncated, artifacts,
             reclaim_count, assignee)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15)
             ON CONFLICT(team_id, id) DO UPDATE SET
                title = excluded.title,
                body = excluded.body,
                state = excluded.state,
                owner = excluded.owner,
                workspace = excluded.workspace,
                depends_on = excluded.depends_on,
                claimed_at = excluded.claimed_at,
                lease_ttl = excluded.lease_ttl,
                summary = excluded.summary,
                summary_truncated = excluded.summary_truncated,
                artifacts = excluded.artifacts,
                reclaim_count = excluded.reclaim_count,
                assignee = excluded.assignee",
            params![
                task.id,
                task.team_id,
                task.title,
                task.body,
                text_of(&task.state, "team_task.state")?,
                task.owner,
                text_of(&task.workspace, "team_task.workspace")?,
                text_of(&task.depends_on, "team_task.depends_on")?,
                task.claimed_at,
                task.lease_ttl,
                task.summary,
                i64::from(task.summary_truncated),
                text_of(&task.artifacts, "team_task.artifacts")?,
                i64::from(task.reclaim_count),
                task.assignee,
            ],
        )?;
        Ok(())
    }

    /// 按**复合键**读一个任务。
    ///
    /// 只收 [`TaskRef`] 而不是 `&str`：`team_task` 的主键是 `(team_id, id)`，单独一个 id
    /// 在库里能命中多行（每个队的 `t1`）。让签名逼调用方表态属于哪个队，比在实现里
    /// 拿 `LIMIT 1` 猜一行安全得多（判据：`a_task_id_is_only_unique_inside_its_team`）。
    pub fn get_task(&self, task: &TaskRef) -> Result<Option<TeamTask>> {
        let conn = self.conn()?;
        let mut stmt = conn.prepare(&format!("{SELECT_TASK} WHERE team_id = ?1 AND id = ?2"))?;
        let mut rows = stmt.query_map(params![task.team_id, task.id], map_task_row)?;
        rows.next().transpose().map_err(Into::into)
    }

    /// 读一个团队的全部任务（按 id 稳定排序，便于断言）。
    pub fn list_tasks(&self, team_id: &str) -> Result<Vec<TeamTask>> {
        let conn = self.conn()?;
        let mut stmt = conn.prepare(&format!("{SELECT_TASK} WHERE team_id = ?1 ORDER BY id"))?;
        let rows = stmt.query_map(params![team_id], map_task_row)?;
        Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
    }
}
