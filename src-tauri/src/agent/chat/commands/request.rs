//! Agent Chat 命令层的 IPC 载荷：[`StreamRequest`] 及其执行地址语义。
//!
//! 载荷形状本身就是契约（前端以驼峰传参）；它被 [`super::context`] 的解析函数与
//! [`super::stream`] 的三个会话启动入口共同消费。

/// Request body for starting a streamed agent session.
///
/// 前端以驼峰命名传参（`agentId` / `workspace` / `prompt`），serde 自动映射到后端 snake_case。
///
/// **没有独立的 `projectId` 字段** —— 项目身份是地址的一个分量（`workspace.projectId`）。
/// 两个并列字段可以独立错配（cwd 取地址、会话 id / 通知取另一个），那正是本任务要消灭的
/// 「可拆分」失真形态；护栏 `check_workspace_session_addressing` 的模块注释里列的就是它。
#[derive(Clone, Debug, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StreamRequest {
    /// Agent identifier (e.g. `deepseek-harness`, `opencode`).
    pub agent_id: String,
    /// **执行地址**（必填）：`projectId` + `worktreePath`（`null` = 主 checkout）。
    ///
    /// # 为什么必填而不是 `Option`
    ///
    /// cwd 是会话语义的一部分：它决定 agent 能读到哪些文件，而 worktree 单元与主仓是**两个**
    /// 执行上下文（git 语义下 1+N）。缺地址时回退主仓会把「必然 cwd 错配的会话」变成正常路径 ——
    /// 更糟的是 pi / opencode 的原生 resume 要求 cwd == 会话 origin，错配要到用户点恢复时才炸。
    /// 所以这里没有兼容分支：前端只有一个地址铸造点（`activeWorkspaceSession`），漏传即编译/反序列化失败。
    pub workspace: crate::common::git::WorkspaceSession,
    /// The user's prompt for this turn.
    pub prompt: String,
    /// File paths to attach as context.
    #[serde(default)]
    pub files: Vec<String>,
    /// Skill IDs to enable for this session.
    #[serde(default)]
    pub skills: Vec<String>,
    /// Approval mode override: `auto` | `confirm`. Falls back to project default.
    #[serde(default)]
    pub mode: Option<String>,
    /// If set, continue this existing session instead of creating a new one.
    #[serde(default)]
    pub session_id: Option<String>,
    /// Model ID selected by the user (per-session / per-turn). `None` falls back
    /// to the agent's configured default.
    #[serde(default)]
    pub model_id: Option<String>,
    /// 会话主题（R7.4）：恢复既有会话时由前端传入 agent 原生标题
    /// （conversation 扫描得到的 `userTitle` / `title`）；新会话留空，由首轮 prompt 兜底。
    #[serde(default)]
    pub topic: Option<String>,
}

impl StreamRequest {
    /// 项目身份 = 地址的 project 分量（**唯一定义**）。
    ///
    /// 存在的意义是让调用点读起来仍是「这个请求的项目」，同时让「第二个 project 字段」在类型上
    /// 不可能出现 —— 会话 id 前缀、通知标签、持久化 cwd 都从这里派生。
    pub(super) fn project_id(&self) -> &str {
        &self.workspace.project_id
    }
}
