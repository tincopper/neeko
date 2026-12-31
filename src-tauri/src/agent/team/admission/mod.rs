//! 内置 agent 的准入事实表 —— **红线 15 的落点**（design §4.4）。
//!
//! # 为什么是一张数据表 + 一个纯函数
//!
//! 「这个 CLI 能不能当团队成员」由 P0 实测的四个事实决定（见
//! `research/admission-matrix.md`）：是否上报 hook、MCP 配置怎么注入、吃什么传输、
//! 审批旁路的命令行开关。这四条**完全是 per-CLI 的数据**。
//!
//! 把它们写成 `if id == "claude" { … }` 是红线 15 明令禁止的形状：那样「claude 支持
//! `--mcp-config`」这句实测结论会散落在通用模块的条件分支里，新增一个 CLI 就要改
//! 通用代码，而「哪些 CLI 支持参数注入」这个问题也随之无法被一条测试问出来。
//!
//! 所以本模块只有四类东西，没有一类是分支：**数据**（[`ADMISSIONS`] / `NOT_SPAWNABLE`）、
//! **查表**（[`admission_for`]）、**由数据推导的纯函数**（[`tier_of`] /
//! [`AgentAdmission::result_channel`] / [`AgentAdmission::launch_refusal`] /
//! [`launchable_agents`]）与**模板渲染**（[`render_argv`] —— 占位符的名字也是数据侧的事实）。
//! `per_cli_facts_live_only_in_the_table` 会读本模块**生产文件**的源码，断言两件事：
//! 没有按 agent id 分支的形状，且每个已准入 id 只出现在它自己那行数据里。
//!
//! # 诚实原则
//!
//! [`AgentAdmission::unverified`] 里的每一条都**原样回给队长**（经
//! `ToolReply::MemberCreated.unverified`）。它存在的理由：B 级证据（配置已装、未跑一轮）
//! 与 A 级证据（实测）在矩阵里长得一样，只有把「我没验过这条」说出来，队长才不会
//! 把不确定的能力当成确定的。
//!
//! 本文件只做 `mod` 声明与 re-export（红线 9）：类型与判定在 [`types`]，数据表与查表在
//! [`table`]，模板渲染在 [`render`]，能力面在 [`capability`]。

mod capability;
mod render;
mod table;
mod types;

#[cfg(test)]
mod tests;

pub use capability::{
    admitted_agent_ids, launch_refusal_for, launchable_agents, refusal_for, LaunchableAgent,
};
pub use render::{needs_credentials_env, render_argv, RenderContext};
pub use table::{admission_for, pty_submit_for, refusal, tier_of, ADMISSIONS};
pub use types::{
    AgentAdmission, ConfigDirSpec, McpTransport, MCP_CONFIG_PLACEHOLDER, MCP_URL_PLACEHOLDER,
    PREAMBLE_PLACEHOLDER, PREAMBLE_UNVERIFIED, TOKEN_ENV_PLACEHOLDER, TOKEN_PLACEHOLDER,
};
