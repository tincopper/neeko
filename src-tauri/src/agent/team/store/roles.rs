//! 角色库（`team_role`，全局共享；v19）。

use anyhow::Result;
use rusqlite::params;

use crate::agent::team::types::RolePreset;

use super::core::TeamStore;
use super::serialize::{map_role_row, text_of, SELECT_ROLE};

impl TeamStore {
    // ═══════════════════════════════════════════════════════════════════
    // team_role（角色库，全局共享；v19）
    // ═══════════════════════════════════════════════════════════════════

    /// 读全部角色预设（按创建时间再按名字稳定排序）。
    pub fn list_roles(&self) -> Result<Vec<RolePreset>> {
        let conn = self.conn()?;
        let mut stmt = conn.prepare(&format!("{SELECT_ROLE} ORDER BY created_at, name"))?;
        let rows = stmt.query_map([], map_role_row)?;
        Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
    }

    /// 按名字读一条预设。
    pub fn get_role(&self, name: &str) -> Result<Option<RolePreset>> {
        let conn = self.conn()?;
        let mut stmt = conn.prepare(&format!("{SELECT_ROLE} WHERE name = ?1"))?;
        let mut rows = stmt.query_map(params![name], map_role_row)?;
        rows.next().transpose().map_err(Into::into)
    }

    /// 插入或覆盖一条预设（名字是主键：同名校 = 编辑）。
    pub fn upsert_role(&self, role: &RolePreset) -> Result<()> {
        let conn = self.conn()?;
        conn.execute(
            "INSERT INTO team_role (name, preamble, cli_preference, approval_policy,
             default_workspace, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)
             ON CONFLICT(name) DO UPDATE SET
                preamble = excluded.preamble,
                cli_preference = excluded.cli_preference,
                approval_policy = excluded.approval_policy,
                default_workspace = excluded.default_workspace,
                created_at = excluded.created_at",
            params![
                role.name,
                role.preamble,
                role.cli_preference,
                role.approval_policy
                    .as_ref()
                    .map(|p| text_of(p, "team_role.approval_policy"))
                    .transpose()?,
                role.default_workspace
                    .as_ref()
                    .map(|w| text_of(w, "team_role.default_workspace"))
                    .transpose()?,
                role.created_at,
            ],
        )?;
        Ok(())
    }

    /// 删除一条预设；返回是否真的删了行（`NotFound` 的裁决在 manager 的镜像上）。
    pub fn delete_role(&self, name: &str) -> Result<bool> {
        let conn = self.conn()?;
        let n = conn.execute("DELETE FROM team_role WHERE name = ?1", params![name])?;
        Ok(n > 0)
    }
}
