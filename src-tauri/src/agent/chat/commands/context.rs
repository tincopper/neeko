//! Agent Chat 命令层 → 会话上下文的解析：agent 配置、项目显示名、执行地址与
//! 会话 id / 上下文 / 恢复游标的铸造。
//!
//! 全部只依赖 `&AppStateWrapper`（不绑定 Tauri 运行时），因此可单测 —— 这里是
//! 「请求 → 可执行上下文」的语义核心，命令层只负责调度它。

use super::request::StreamRequest;
use crate::agent::chat::adapter::{AgentContext, AgentKind};
use crate::agent::chat::session_store::{
    PersistedSessionKind, PersistedTitleSource, ResumeCursor, SessionStatus,
};
use crate::common::agent::types::AgentConfig;
use crate::core::project::ProjectEnvironment;
use crate::AppError;
use crate::AppStateWrapper;

/// Map a project environment to the protocol's `env` string.
pub(crate) fn env_label(env: &ProjectEnvironment) -> String {
    match env {
        ProjectEnvironment::Local => "local".into(),
        #[cfg(target_os = "windows")]
        ProjectEnvironment::Wsl { .. } => "wsl".into(),
        ProjectEnvironment::Remote { .. } => "ssh".into(),
    }
}

/// Resolve the agent config（数据对象）from the agent manager（clone 快照）。
pub(crate) fn resolve_agent_config(
    state: &AppStateWrapper,
    agent_id: &str,
) -> Result<AgentConfig, AppError> {
    let am = state.agent_manager.lock().map_err(AppError::from)?;
    am.get_agent(agent_id)
        .cloned()
        .ok_or_else(|| AppError::NotFound(format!("agent not found: {agent_id}")))
}

/// 项目显示名（地址的 project 分量 → 人可读名）。
///
/// **只读 name**：env 与 cwd 由 [`resolve_workspace_ctx`] 在同一次地址解析里给出 —— 若这里也
/// 返回 env，同一个请求就会有两条取 env 的路径（展示与执行可能不同源）。
pub(crate) fn project_name(state: &AppStateWrapper, project_id: &str) -> Result<String, AppError> {
    let pm = state.project_manager.lock().map_err(AppError::from)?;
    pm.get_project(project_id)
        .map(|p| p.name.clone())
        .ok_or_else(|| AppError::NotFound(format!("project not found: {project_id}")))
}

/// 执行地址 → `(name, env, cwd)`：cwd 取该 Workspace 的根（worktree 单元 = 工作树根）。
///
/// 解析只走 [`AppStateWrapper::resolve_workspace_target_with_env`]：它同时给出项目环境、执行目标
/// 与**校验后**的 Workspace 根；自己拼路径会绕开 worktree 归属校验（红线 8 同类）。
///
/// 形参收 `&AppStateWrapper`（而非 `State<'_, _>`）：解析与会话上下文是域逻辑，不该绑定 Tauri
/// 运行时 —— 否则这段（本任务的语义核心）就无法单测。
pub(crate) async fn resolve_workspace_ctx(
    state: &AppStateWrapper,
    workspace: &crate::common::git::WorkspaceSession,
) -> Result<(String, String, String), AppError> {
    let name = project_name(state, &workspace.project_id)?;
    let (environment, _target, repo) = state.resolve_workspace_target_with_env(workspace).await?;
    Ok((name, env_label(&environment), repo.root().to_owned()))
}

/// Generate a session id: `ac_{project_prefix}_{nanos:hex}`.
fn new_session_id(project_id: &str) -> String {
    use std::time::{SystemTime, UNIX_EPOCH};
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    format!("ac_{}_{:x}", &project_id[..8.min(project_id.len())], nanos)
}

/// Build the shared `AgentContext` for a stream request.
pub(super) fn build_context(req: &StreamRequest, cwd: &str, session_id: &str) -> AgentContext {
    AgentContext {
        agent_id: req.agent_id.clone(),
        session_id: session_id.to_string(),
        cwd: cwd.to_string(),
        workspace: req.workspace.clone(),
        project_name: String::new(), // 由调用方覆盖
        env: String::new(),
        skills: req.skills.clone(),
        files: req.files.clone(),
        mode: req.mode.clone().unwrap_or_else(|| "auto".into()),
        prompt: req.prompt.clone(),
        model_id: req.model_id.clone(),
        ephemeral: false,
    }
}

/// 解析 agent + 项目上下文，生成会话 id 与 `AgentContext`。
///
/// # 为什么抽出来
///
/// `agent_stream`（新建）、`agent_chat_resume`、`agent_chat_open` 三个入口的前置
/// 序列完全相同：`resolve_agent_config` → `resolve_workspace_ctx` → `new_session_id`
/// → `build_context` → 补 `project_name` / `env`。已到 DRY 门槛（第 3 次），
/// 而且任何一处新增校验（如「该 agent 能不能静默开会话」）都必须同步三次 ——
/// 那是不必要的耦合。
///
/// `silent` = 清空 `prompt`（不自动发首轮）。它与「哪个入口」无关，是会话的**启动
/// 形态**，所以放在这里而不是让三个调用方各自覆盖。
pub(super) async fn resolve_session_context(
    state: &AppStateWrapper,
    req: &StreamRequest,
    silent: bool,
) -> Result<(AgentConfig, String, AgentContext), AppError> {
    let agent = resolve_agent_config(state, &req.agent_id)?;
    let (project_name, env, cwd) = resolve_workspace_ctx(state, &req.workspace).await?;
    let session_id = new_session_id(req.project_id());

    let mut context = build_context(req, &cwd, &session_id);
    context.project_name = project_name;
    context.env = env;
    if silent {
        context.prompt = String::new();
    }

    Ok((agent, session_id, context))
}

/// Build the resume cursor for chat session persistence (P2).
///
/// `cwd` 必须是**解析后的执行根**（`AgentContext.cwd`），不是项目 ID：pi / opencode 的原生 resume
/// 要求 cwd == 会话 origin，写错会让恢复在更晚的地方报 `Session found in different project`。
pub(super) fn build_resume_cursor(
    req: &StreamRequest,
    session_id: &str,
    cwd: &str,
) -> ResumeCursor {
    ResumeCursor {
        session_id: session_id.to_string(),
        agent_kind: AgentKind::from_agent_id(&req.agent_id),
        agent_id: req.agent_id.clone(),
        cwd: cwd.to_string(),
        model: String::new(),
        runtime_mode: req.mode.clone().unwrap_or_else(|| "auto".into()),
        turn_count: 0,
        status: SessionStatus::Running,
        last_activity: chrono::Utc::now().to_rfc3339(),
        // 侧栏列的创建期默认值：标题 / 可见性由注册表在**首次用户输入**时写穿，
        // 这里只负责把身份与地址坐实（否则重启后这些行无法定位单元）。
        kind: PersistedSessionKind::Chat,
        project_id: req.workspace.project_id.clone(),
        worktree_path: req.workspace.worktree_path.clone(),
        title: String::new(),
        title_source: PersistedTitleSource::Placeholder,
        has_user_input: false,
        native_session_id: None,
        docked_only: false,
        started_at: chrono::Utc::now().to_rfc3339(),
    }
}
