//! 角色库预设与成员位角色提示。

use serde::{Deserialize, Serialize};

use super::member::ApprovalPolicy;
use super::team::Workspace;

/// 角色库里的一条预设（`team_role` 表，全局共享，不隶属任何队）。
///
/// `approval_policy` / `default_workspace` 是 spawn 时刻的**缺省覆盖**：显式参数 >
/// persona > 团队缺省（三层，见 `mcp::dispatch::spawn`）。`cli_preference` 只是
/// **建议**（面板预选 / 队长读 `team_options` 时参考），不是判据 —— 准入判据仍然
/// 只在 `admission` 表里（红线 15：persona 是数据，不是代码分支）。
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentRoleHint {
    /// 哪个 CLI（`AgentConfig.id`）。
    pub agent_id: String,
    /// 用哪个角色（角色库 [`RolePreset::name`]）。
    pub persona: String,
}

/// 角色库里的一条预设（`team_role` 表，全局共享，不隶属任何队）。
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RolePreset {
    /// 角色名（主键；spawn 传这个名字，成员行快照这个名字）。
    pub name: String,
    /// 人设正文（进成员 argv 的那段；**英文**，与角色 preamble 同一读者）。
    pub preamble: String,
    /// 建议用哪个 CLI 当这个角色（`AgentConfig.id`；`None` = 不建议）。
    pub cli_preference: Option<String>,
    /// spawn 时未显式传 `approval_policy` 时的覆盖；`None` = 落回团队缺省。
    pub approval_policy: Option<ApprovalPolicy>,
    /// spawn 时未显式传 `workspace` 时的覆盖；`None` = 落回团队缺省。
    pub default_workspace: Option<Workspace>,
    /// 创建时间（epoch 毫秒；排序用）。
    pub created_at: i64,
}
