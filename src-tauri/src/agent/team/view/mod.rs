//! 团队视图（**快照的唯一构造点**）—— 两个入口层共用：MCP 工具面（`mcp::dispatch::status`）
//! 与本地 Tauri 命令（`commands::team_snapshot` / `team_task_detail` / `team_member_detail`）。
//!
//! # 为什么视图构造不在入口层
//!
//! 两个消费者都是**入口层**（一个面向模型、一个面向前端），谁都不能拥有视图构造：让 MCP 侧
//! 拥有，面板就得复制一份；让面板拥有，`team_status` 与面板就会各自解释「租约剩余秒」是
//! 怎么算的。而这类推导的漂移是静默的 —— 两边都自洽，只是数字不同。
//!
//! 所以：**推导一份**（本文件），入口层只做「翻译 / 授权 / 校验」与「取快照」。
//!
//! # 红线 4 的结构性落点：`body` 不进列路径
//!
//! [`TeamTask::body`] 是**派活正文**（prompt），长度无上限。列路径（[`TaskCard`]）里没有这个
//! 字段，所以「列载荷无界」在类型层面就不可能发生 —— 不是靠调用方自律，是靠**没有那个字段**。
//! 要正文只有两条路：`team_task_detail`（点开才拉，与「成员 transcript 按需拉取」同一条原则）
//! 或 MCP 的 `task_list`（那边的契约见 `mcp::dispatch`）。
//!
//! [`TaskCard::summary`] 是另一件事：它由 `store::clamp_summary` 硬截到 4 KiB 并带
//! `summary_truncated` 标记，所以可以进列。
//!
//! # [`MAX_BOARD_TASKS`] 不是分页
//!
//! 它是**列载荷上界**：一个团队正常有几十个任务，但「正常」不是保证。没有上界时，一个
//! 脚本化的队长可以造出几千行任务板，而前端每次脉冲都要把整块板拉一遍 —— 那就是红线 4
//! 在时间维度上的破法（单次载荷不大，但每次都大）。超出时**不报错、不静默丢**：置
//! [`TeamSnapshot::tasks_truncated`] 让面板能说「只显示了前 200 个」，真分页是面板自己的事。

mod board;
mod member;
mod task;

#[cfg(test)]
mod tests;

pub use board::{
    list_roles, list_teams, list_teams_scoped, team_snapshot, team_status_view, RoleList, TeamList,
    TeamSnapshot, TeamStatusView, TeamSummary, MAX_BOARD_TASKS, MAX_LISTED_ROLES, MAX_LISTED_TEAMS,
};
pub use member::{
    member_detail, LiveSession, MemberDetail, MemberSession, MemberSessionLookup, MemberStatusView,
    NoSessions, MAX_MEMBER_EVENTS,
};
pub use task::{
    task_detail, task_events, MemberEventView, TaskCard, TaskDetail, TaskEventsPage,
    MAX_TASK_EVENTS,
};
