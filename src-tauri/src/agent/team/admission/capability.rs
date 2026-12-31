//! 能力面（面板置灰的数据面）：由准入表推导 `launchable_agents` 与拒绝理由。

use super::table::{admission_for, ADMISSIONS};
use crate::agent::team::types::MemberRole;

// ───────────────────── 能力面（面板置灰的数据面） ─────────────────

/// 一个可选 agent 的**启动可行性**：面板据此置灰并显示原因（prd R0.4）。
///
/// # 为何要把它做成数据而不是让 UI 自己拼
///
/// “能不能启动”是三个输入的函数（技能面 / 注入档 / 凭证路），其中两个今天还在变。
/// 让 UI 拼一遍，就多一个会漂移的阀值 —— 而它漂移的表现是「用户点到必然失败的按钮」
/// 或「明明能跑的成员被置灰」。两侧读同一份纯函数就不会。
#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LaunchableAgent {
    /// `AgentConfig.id`。
    pub agent_id: String,
    /// `None` = 现在能拉起成员；`Some(理由)` = 置灰理由（可读，面向人）。
    pub refusal: Option<String>,
}

/// 准入表里全部 agent id（**域内可用的纯函数入口**，不读 `AgentManager`）。
///
/// # 为何需要它
///
/// [`launchable_agents`] 输入是一份 id 清单，而域里有两类调用方拿不到那份清单：
/// - 执行层（`execution::plan_member_spawn`）要在**域内部**渲染队长 preamble；
/// - 它不认识 `AgentManager`（那是组合根的东西），也不应该认识。
///
/// 所以“本域知道的 CLI”就取自本文件的数据表本身 —— 仍是**一个**真相源（红线 15）。
/// 用户自定义 CLI 不在表里（它们没有准入事实，`launchable_agents` 会逐个说清理由），
/// 因此这份清单不会漏掉任何**能起**的 CLI。
#[must_use]
pub fn admitted_agent_ids() -> Vec<String> {
    ADMISSIONS
        .iter()
        .map(|row| row.agent_id.to_owned())
        .collect()
}

/// 把一份 agent id 清单映射成能力面。**纯函数**，不读库、不读表以外的任何东西。
///
/// 输入由命令层给（`AgentManager::get_agents` — 含用户自定义 CLI，它们才是“不在准入表
/// 里”那一类的主体）。输出按 `agent_id` 排序并去重：面板按这个顺序渲染，不排序会让
/// 每次打开面板的顺序都有可能不同。
#[must_use]
pub fn launchable_agents(agent_ids: &[String], role: MemberRole) -> Vec<LaunchableAgent> {
    let mut ids: Vec<&str> = agent_ids.iter().map(String::as_str).collect();
    ids.sort_unstable();
    ids.dedup();
    ids.into_iter()
        .map(|agent_id| launchable_agent(agent_id, role))
        .collect()
}

/// 角色 → 该问哪一条判据（**选路**，不是重写判据）。
///
/// 队长比成员多一条前置：它必须在启动时就收到角色 preamble（`prompt_argv` 非空），
/// 因为队长的第一个动作没有人能替它触发。两条判据本身都在 [`AgentAdmission`] 上
/// （[`AgentAdmission::lead_refusal`] 复用 [`AgentAdmission::launch_refusal`]），
/// 所以这里只有 `match`，没有一句复制的逻辑。
///
/// 为什么放在准入域而不是执行层：**问「谁能当 X」是准入问题**，执行层只是另一个提问者。
/// 把它留在执行层，面板就只能问成员那一半（`team_launchable_agents` 曾因此回答错问题）。
#[must_use]
pub fn refusal_for(role: MemberRole, agent_id: &str) -> Option<String> {
    match (role, admission_for(agent_id)) {
        (MemberRole::Lead, Some(admission)) => admission.lead_refusal(),
        (MemberRole::Worker, Some(admission)) => admission.launch_refusal(),
        // 不在准入表里（`dsh` / 用户自定义 CLI）对**两种角色**都不是「可启动」：
        // `launch_refusal_for` 的拒绝文案已经说清缺的是哪个事实，直接复用 ——
        // 这里若返回 `None`，面板会把一个永远起不来的 CLI 显示成可用。
        _ => launch_refusal_for(agent_id),
    }
}

/// 单个 agent 的能力面：**准入表是唯一判据**（不在表里 = 也说清楚）。
fn launchable_agent(agent_id: &str, role: MemberRole) -> LaunchableAgent {
    LaunchableAgent {
        agent_id: agent_id.to_owned(),
        refusal: refusal_for(role, agent_id),
    }
}

/// 单个 id 的「能不能当成员」理由：`None` = 能，`Some(理由)` = 不能（可读，面向人）。
///
/// # 为何要把这个三行函数抽出来
///
/// 「不在准入表」与「在表里但起不来」是**两条不同的事实**，但调用方要的是同一个答案
/// （「能还是不能，为什么」）。三处需要它：面板（`team_launchable_agents`）、团队配置的
/// 构造期校验（`bootstrap::validate_config` 的池子校验）、以及 `TeamOptions.members`。
/// 各写一份的话，面板与配置校验会用两句不同的话描述同一个 CLI —— 用户以为遇到两个故障。
#[must_use]
pub fn launch_refusal_for(agent_id: &str) -> Option<String> {
    admission_for(agent_id)
        .map(|admission| admission.launch_refusal())
        // 不在准入表里（`dsh` / 用户自定义 CLI）：不说“不支持”而说清楚缺的是哪个事实，
        // 否则用户会以为再试一次就会好。
        .unwrap_or_else(|| {
            Some(format!(
                "agent `{agent_id}` is not in the team admission table, so Neeko does not know how \
                 to give it the team tool surface; admitted agent ids: {}",
                ADMISSIONS
                    .iter()
                    .map(|row| row.agent_id)
                    .collect::<Vec<_>>()
                    .join(", ")
            ))
        })
}
