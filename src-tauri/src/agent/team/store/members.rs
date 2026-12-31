//! roster 的成员实体：`team_member` 行的 CRUD。

use anyhow::{Context, Result};
use rusqlite::params;

use crate::agent::team::types::TeamMember;

use super::core::TeamStore;
use super::serialize::{map_member_row, text_of, SELECT_MEMBER};

impl TeamStore {
    // ═══════════════════════════════════════════════════════════════════
    // team_member
    // ═══════════════════════════════════════════════════════════════════

    /// 插入或覆盖一名成员。
    pub fn upsert_member(&self, member: &TeamMember) -> Result<()> {
        let conn = self.conn()?;
        conn.execute(
            "INSERT INTO team_member (id, team_id, name, role, agent_id, model, session_id,
             workspace, channel, result_channel, tier, approval_policy,
             mcp_injection, last_seq, state, token_hash, joined_at, persona, agent_session_id,
             sealed_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20)
             ON CONFLICT(id) DO UPDATE SET
                name = excluded.name,
                role = excluded.role,
                agent_id = excluded.agent_id,
                model = excluded.model,
                session_id = excluded.session_id,
                workspace = excluded.workspace,
                channel = excluded.channel,
                result_channel = excluded.result_channel,
                tier = excluded.tier,
                approval_policy = excluded.approval_policy,
                mcp_injection = excluded.mcp_injection,
                last_seq = excluded.last_seq,
                state = excluded.state,
                token_hash = excluded.token_hash,
                joined_at = excluded.joined_at,
                persona = excluded.persona,
                agent_session_id = excluded.agent_session_id,
                sealed_at = excluded.sealed_at",
            params![
                member.id,
                member.team_id,
                member.name,
                text_of(&member.role, "team_member.role")?,
                member.agent_id,
                member.model,
                member.session_id,
                text_of(&member.workspace, "team_member.workspace")?,
                text_of(&member.channel, "team_member.channel")?,
                text_of(&member.result_channel, "team_member.result_channel")?,
                text_of(&member.tier, "team_member.tier")?,
                text_of(&member.approval_policy, "team_member.approval_policy")?,
                text_of(&member.mcp_injection, "team_member.mcp_injection")?,
                i64::try_from(member.last_seq).context("last_seq exceeds i64")?,
                text_of(&member.state, "team_member.state")?,
                member.token_hash,
                member.joined_at,
                member
                    .persona
                    .as_ref()
                    .map(serde_json::to_string)
                    .transpose()?,
                member.agent_session_id,
                member.sealed_at,
            ],
        )?;
        Ok(())
    }

    /// 按 id 读一名成员。
    pub fn get_member(&self, id: &str) -> Result<Option<TeamMember>> {
        let conn = self.conn()?;
        let mut stmt = conn.prepare(&format!("{SELECT_MEMBER} WHERE id = ?1"))?;
        let mut rows = stmt.query_map(params![id], map_member_row)?;
        rows.next().transpose().map_err(Into::into)
    }

    /// 读一个团队的全部成员。
    pub fn list_members(&self, team_id: &str) -> Result<Vec<TeamMember>> {
        let conn = self.conn()?;
        let mut stmt = conn.prepare(&format!(
            "{SELECT_MEMBER} WHERE team_id = ?1 ORDER BY joined_at"
        ))?;
        let rows = stmt.query_map(params![team_id], map_member_row)?;
        Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
    }
}
