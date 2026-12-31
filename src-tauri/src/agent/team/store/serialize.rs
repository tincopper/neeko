//! `team*` 行 ↔ 结构体的映射，以及枚举 ↔ TEXT 的可读编码。

use anyhow::{Context, Result};
use serde::de::DeserializeOwned;
use serde::Serialize;
use std::path::{Path, PathBuf};

use crate::agent::team::types::{
    Artifact, MemberRole, MemberState, Persona, RolePreset, Team, TeamMember, TeamTask,
    TeamTaskState, Workspace,
};

pub(super) const SELECT_TEAM: &str = "SELECT id, name, lead_agent_id, project_path,
    project_id, created_at, sealed_at, state, allowed_agent_ids, default_model,
    default_workspace, default_approval_policy, max_members, default_persona, role_hints,
    workspace_worktree FROM team";

pub(super) const SELECT_MEMBER: &str =
    "SELECT id, team_id, name, role, agent_id, model, session_id,
    workspace, channel, result_channel, tier, approval_policy, mcp_injection,
    last_seq, state, token_hash, joined_at, persona, agent_session_id, sealed_at FROM team_member";

pub(super) const SELECT_ROLE: &str = "SELECT name, preamble, cli_preference, approval_policy,
    default_workspace, created_at FROM team_role";

pub(super) const SELECT_TASK: &str = "SELECT id, team_id, title, body, state, owner, workspace,
    depends_on, claimed_at, lease_ttl, summary, summary_truncated, artifacts, reclaim_count,
    assignee
    FROM team_task";

pub(super) fn map_team_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<Team> {
    let max_members: i64 = row.get(12)?;
    Ok(Team {
        id: row.get(0)?,
        name: row.get(1)?,
        lead_agent_id: row.get(2)?,
        project_path: PathBuf::from(row.get::<_, String>(3)?),
        // 空串 = v16 之前建的行（见 `v15_to_v16` 的文档），不是「没有项目」。
        project_id: row.get(4)?,
        created_at: row.get(5)?,
        sealed_at: row.get(6)?,
        state: column_json(row.get::<_, String>(7)?, "team.state")?,
        allowed_agent_ids: column_json(row.get::<_, String>(8)?, "team.allowed_agent_ids")?,
        default_model: row.get(9)?,
        default_workspace: column_json(row.get::<_, String>(10)?, "team.default_workspace")?,
        default_approval_policy: column_json(
            row.get::<_, String>(11)?,
            "team.default_approval_policy",
        )?,
        max_members: u32::try_from(max_members)
            .map_err(|_| conversion_failure("team.max_members", "out of range"))?,
        default_persona: row.get(13)?,
        role_hints: column_json(row.get::<_, String>(14)?, "team.role_hints")?,
        // NULL = 主 checkout（或 v23 之前建的行，见 `v22_to_v23`）。
        workspace_worktree: row.get::<_, Option<String>>(15)?.map(PathBuf::from),
    })
}

pub(super) fn map_member_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<TeamMember> {
    let last_seq: i64 = row.get(13)?;
    Ok(TeamMember {
        id: row.get(0)?,
        team_id: row.get(1)?,
        name: row.get(2)?,
        role: column_json::<MemberRole>(row.get::<_, String>(3)?, "team_member.role")?,
        agent_id: row.get(4)?,
        model: row.get(5)?,
        session_id: row.get(6)?,
        workspace: column_json::<Workspace>(row.get::<_, String>(7)?, "team_member.workspace")?,
        channel: column_json(row.get::<_, String>(8)?, "team_member.channel")?,
        result_channel: column_json(row.get::<_, String>(9)?, "team_member.result_channel")?,
        tier: column_json(row.get::<_, String>(10)?, "team_member.tier")?,
        approval_policy: column_json(row.get::<_, String>(11)?, "team_member.approval_policy")?,
        mcp_injection: column_json(row.get::<_, String>(12)?, "team_member.mcp_injection")?,
        last_seq: u64::try_from(last_seq)
            .map_err(|_| conversion_failure("team_member.last_seq", "negative seq"))?,
        state: column_json::<MemberState>(row.get::<_, String>(14)?, "team_member.state")?,
        token_hash: row.get(15)?,
        joined_at: row.get(16)?,
        persona: row
            .get::<_, Option<String>>(17)?
            .map(|raw| column_json::<Persona>(raw, "team_member.persona"))
            .transpose()?,
        agent_session_id: row.get(18)?,
        sealed_at: row.get(19)?,
    })
}

pub(super) fn map_role_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<RolePreset> {
    Ok(RolePreset {
        name: row.get(0)?,
        preamble: row.get(1)?,
        cli_preference: row.get(2)?,
        approval_policy: row
            .get::<_, Option<String>>(3)?
            .map(|raw| {
                column_json::<crate::agent::team::types::ApprovalPolicy>(
                    raw,
                    "team_role.approval_policy",
                )
            })
            .transpose()?,
        default_workspace: row
            .get::<_, Option<String>>(4)?
            .map(|raw| column_json::<Workspace>(raw, "team_role.default_workspace"))
            .transpose()?,
        created_at: row.get(5)?,
    })
}

pub(super) fn map_task_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<TeamTask> {
    let reclaim_count: i64 = row.get(13)?;
    Ok(TeamTask {
        id: row.get(0)?,
        team_id: row.get(1)?,
        title: row.get(2)?,
        body: row.get(3)?,
        state: column_json::<TeamTaskState>(row.get::<_, String>(4)?, "team_task.state")?,
        owner: row.get(5)?,
        workspace: column_json::<Workspace>(row.get::<_, String>(6)?, "team_task.workspace")?,
        depends_on: column_json(row.get::<_, String>(7)?, "team_task.depends_on")?,
        claimed_at: row.get(8)?,
        lease_ttl: row.get(9)?,
        summary: row.get(10)?,
        summary_truncated: row.get::<_, i64>(11)? != 0,
        artifacts: column_json::<Vec<Artifact>>(row.get::<_, String>(12)?, "team_task.artifacts")?,
        reclaim_count: u32::try_from(reclaim_count)
            .map_err(|_| conversion_failure("team_task.reclaim_count", "out of range"))?,
        // 列在 `SELECT_TASK` 的末尾（v24 追加，见 `v23_to_v24`）。夹具刻意取非默认值：
        // `None` 是「未指派」，用 `None` 打底会让「这一列根本没写进库」变绿。
        assignee: row.get(14)?,
    })
}

/// 枚举/结构体 → 库里可读的 TEXT。
///
/// 无载荷变体存裸 snake_case（`in_progress`），带载荷变体存 JSON
/// （`{"worktree":{"path":"…"}}`）—— 两种都是同一份 serde 表示，不需要第二张映射表。
pub(super) fn text_of<T: Serialize>(value: &T, column: &'static str) -> Result<String> {
    let encoded = serde_json::to_value(value).with_context(|| format!("encode {column}"))?;
    match encoded {
        serde_json::Value::String(text) => Ok(text),
        other => Ok(other.to_string()),
    }
}

fn value_of<T: DeserializeOwned>(text: &str, column: &'static str) -> Result<T> {
    let value = if text.starts_with('{') || text.starts_with('[') {
        serde_json::from_str(text).with_context(|| format!("decode {column}"))?
    } else {
        serde_json::Value::String(text.to_owned())
    };
    serde_json::from_value(value).with_context(|| format!("decode {column}"))
}

fn column_json<T: DeserializeOwned>(text: String, column: &'static str) -> rusqlite::Result<T> {
    value_of(&text, column).map_err(|err| conversion_failure(column, &err.to_string()))
}

fn conversion_failure(column: &'static str, reason: &str) -> rusqlite::Error {
    rusqlite::Error::FromSqlConversionFailure(
        0,
        rusqlite::types::Type::Text,
        format!("{column}: {reason}").into(),
    )
}

/// 路径 → TEXT。非 UTF-8 路径**显式报错**而不是 `to_string_lossy`：
/// 静默改掉一个字节会让「worktree 路径」指向别处。
pub(super) fn path_text(path: &Path) -> Result<String> {
    path.to_str()
        .map(ToOwned::to_owned)
        .with_context(|| format!("path is not valid UTF-8: {}", path.display()))
}
