use super::core::TeamManager;
use crate::agent::team::identity::preamble::MAX_PERSONA_CHARS;
use crate::agent::team::mcp::dispatch::reject_control_chars;
use crate::agent::team::types::RolePreset;
use crate::common::error::AppError;

impl TeamManager {
    /// 全部角色预设（按创建时间再按名字稳定排序；纯读，不唤醒等待者）。
    #[must_use]
    pub fn list_roles(&self) -> Vec<RolePreset> {
        let mut roles: Vec<RolePreset> = self.inner.lock().roles.values().cloned().collect();
        roles.sort_by(|a, b| (a.created_at, a.name.as_str()).cmp(&(b.created_at, b.name.as_str())));
        roles
    }

    /// 按名字解析一条预设；不存在 ⇒ `NotFound` 并**列出可用名单** —— 与池子拒绝
    /// 同一模式（只说「不行」不说「有谁」，队长只能靠试）。
    pub fn resolve_role(&self, name: &str) -> Result<RolePreset, AppError> {
        let inner = self.inner.lock();
        inner.roles.get(name).cloned().ok_or_else(|| {
            let mut names: Vec<&str> = inner.roles.keys().map(String::as_str).collect();
            names.sort_unstable();
            let available = if names.is_empty() {
                "none saved yet".to_owned()
            } else {
                names.join(", ")
            };
            AppError::NotFound(format!(
                "unknown persona `{name}`; saved personas: {available}"
            ))
        })
    }

    /// 保存（新增或编辑）一条预设：先校验，再**同一把锁内**写库 + 改镜像。
    pub fn save_role(&self, mut role: RolePreset) -> Result<(), AppError> {
        role.name = role.name.trim().to_owned();
        role.preamble = role.preamble.trim().to_owned();
        validate_role(&role)?;
        {
            let mut inner = self.lock_writing();
            self.store.upsert_role(&role)?;
            inner.roles.insert(role.name.clone(), role);
        }
        Ok(())
    }

    /// 删除一条预设；不存在 ⇒ `NotFound`（不合成假成功）。
    pub fn delete_role(&self, name: &str) -> Result<(), AppError> {
        {
            let mut inner = self.lock_writing();
            if !inner.roles.contains_key(name) {
                return Err(AppError::NotFound(format!(
                    "unknown persona `{name}`; nothing to delete"
                )));
            }
            self.store.delete_role(name)?;
            inner.roles.remove(name);
        }
        Ok(())
    }
}

/// 角色预设的**保存期**校验（`save_role` 的唯一判据）。
///
/// persona 正文会进成员 argv（`identity::with_persona`），所以控制字符判据与
/// `model` / `name` 的同源（[`crate::agent::team::mcp::dispatch::reject_control_chars`]，
/// §2.1「只有一个实现」）；长度上限在**这里**拒绝而不是截断 —— 用户手写的文本被
/// 砍短比被拒绝更难排查。
fn validate_role(role: &RolePreset) -> Result<(), AppError> {
    const WIRE: &str = "team_role";
    if role.name.is_empty() {
        return Err(AppError::InvalidInput(
            "`name` for team_role must not be empty".to_owned(),
        ));
    }
    if role.name.chars().count() > 64 {
        return Err(AppError::InvalidInput(format!(
            "`name` for {WIRE} must be at most 64 characters; got `{}`",
            role.name
        )));
    }
    reject_control_chars(WIRE, "name", &role.name)?;
    if role.preamble.is_empty() {
        return Err(AppError::InvalidInput(
            "`preamble` for team_role must not be empty (omit the preset instead)".to_owned(),
        ));
    }
    let len = role.preamble.chars().count();
    if len > MAX_PERSONA_CHARS {
        return Err(AppError::InvalidInput(format!(
            "`preamble` for {WIRE} is {len} characters; the budget for a persona is \
             {MAX_PERSONA_CHARS} (the role preamble it is appended to already takes the rest)"
        )));
    }
    reject_control_chars(WIRE, "preamble", &role.preamble)?;
    if let Some(cli) = role.cli_preference.as_deref() {
        reject_control_chars(WIRE, "cli_preference", cli)?;
    }
    Ok(())
}
