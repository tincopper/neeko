//! roster 的父实体：团队行的 CRUD。

use anyhow::Result;
use rusqlite::params;

use crate::agent::team::types::Team;

use super::core::TeamStore;
use super::serialize::{map_team_row, path_text, text_of, SELECT_TEAM};

impl TeamStore {
    // ═══════════════════════════════════════════════════════════════════
    // team
    // ═══════════════════════════════════════════════════════════════════

    /// 插入或覆盖一个团队。
    pub fn upsert_team(&self, team: &Team) -> Result<()> {
        let conn = self.conn()?;
        conn.execute(
            "INSERT INTO team (id, name, lead_agent_id, project_path,
             project_id, created_at, sealed_at, state, allowed_agent_ids, default_model,
             default_workspace, default_approval_policy, max_members, default_persona, role_hints,
             workspace_worktree)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16)
             ON CONFLICT(id) DO UPDATE SET
                name = excluded.name,
                lead_agent_id = excluded.lead_agent_id,
                project_path = excluded.project_path,
                project_id = excluded.project_id,
                created_at = excluded.created_at,
                sealed_at = excluded.sealed_at,
                state = excluded.state,
                allowed_agent_ids = excluded.allowed_agent_ids,
                default_model = excluded.default_model,
                default_workspace = excluded.default_workspace,
                default_approval_policy = excluded.default_approval_policy,
                max_members = excluded.max_members,
                default_persona = excluded.default_persona,
                role_hints = excluded.role_hints,
                workspace_worktree = excluded.workspace_worktree",
            params![
                team.id,
                team.name,
                team.lead_agent_id,
                path_text(&team.project_path)?,
                team.project_id,
                team.created_at,
                team.sealed_at,
                text_of(&team.state, "team.state")?,
                text_of(&team.allowed_agent_ids, "team.allowed_agent_ids")?,
                team.default_model,
                text_of(&team.default_workspace, "team.default_workspace")?,
                text_of(
                    &team.default_approval_policy,
                    "team.default_approval_policy"
                )?,
                i64::from(team.max_members),
                team.default_persona,
                text_of(&team.role_hints, "team.role_hints")?,
                team.workspace_worktree
                    .as_deref()
                    .map(path_text)
                    .transpose()?,
            ],
        )?;
        Ok(())
    }

    /// 按 id 读一个团队。
    pub fn get_team(&self, id: &str) -> Result<Option<Team>> {
        let conn = self.conn()?;
        let mut stmt = conn.prepare(&format!("{SELECT_TEAM} WHERE id = ?1"))?;
        let mut rows = stmt.query_map(params![id], map_team_row)?;
        rows.next().transpose().map_err(Into::into)
    }

    /// 读全部团队（启动恢复用）。
    pub fn list_teams(&self) -> Result<Vec<Team>> {
        let conn = self.conn()?;
        let mut stmt = conn.prepare(&format!("{SELECT_TEAM} ORDER BY created_at"))?;
        let rows = stmt.query_map([], map_team_row)?;
        Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
    }

    /// **永久删除**一个团队行（连同它的成员 / 任务 / 审计）。
    ///
    /// # 为什么只有一条 `DELETE`
    ///
    /// `team_member` / `team_task` / `team_event` 都声明了 `team_id … REFERENCES team(id)
    /// ON DELETE CASCADE`，而池里每条连接的 `PRAGMA foreign_keys=ON` 由
    /// [`crate::common::db::pool::open_pool`] 的 `with_init` 保证（见那里的注释：pragma 是
    /// per-connection 的，池懒建连接，只能挂在 `with_init` 上）。所以删父行就是删整队 ——
    /// 在 Rust 里手写四张表的删除顺序是第二份级联定义，两份一旦漂移，症状是「删了队但板上
    /// 还留着任务」（看不见的孤儿行）。
    ///
    /// # 调用方必须已经判过状态
    ///
    /// 本方法**不做**任何业务判断（这一层没有业务判断，见模块文档）：`active` / `closing`
    /// 的队也能被它删掉。判据在 [`crate::agent::team::manager::TeamManager::delete_team`]。
    pub fn delete_team(&self, id: &str) -> Result<()> {
        let conn = self.conn()?;
        conn.execute("DELETE FROM team WHERE id = ?1", params![id])?;
        Ok(())
    }
}
