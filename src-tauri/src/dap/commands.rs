//! Tauri commands for DAP — thin IPC only.
//!
//! 命令层只做参数接收 + 调度（AGENTS.md Review Gate #6）：会话/断点/配置编排在
//! [`super::manager`]，无头构建在 [`super::build`]，进程与目录控制细节不在本层。

use std::sync::Arc;

use tauri::{AppHandle, Manager, State};

use super::attempts::{
    AcceptedAttempt, DebugAttempt, DebugAttemptEvent, DebugAttemptEventKind, DebugRequest,
};
use super::build;
use super::discover::EntryPoint;
use super::events::{DapEventSink, TauriEventSink};
use super::launch_config;
use super::project_context;
use super::types::{
    BreakpointLine, BreakpointSpec, DapSessionInfo, DebugBuildOutput, JavaJdtlsTarget,
    LaunchConfig, StackFrameDto, VariableDto,
};
use crate::common::types::FileContent;
use crate::AppError;
use crate::AppStateWrapper;

/// 把命令层的 `AppHandle` 适配成 domain 的事件端口。
///
/// 控制层是 Tauri 运行时与领域模型的翻译官（AGENTS.md Review Gate #6）：
/// `tauri` 类型到此为止，`manager` 只认 [`DapEventSink`]。
fn event_sink(app: AppHandle) -> Arc<dyn DapEventSink> {
    Arc::new(TauriEventSink::new(app))
}

fn emit_attempt_event(app: AppHandle, kind: DebugAttemptEventKind, attempt: DebugAttempt) {
    event_sink(app).attempt_event(DebugAttemptEvent { kind, attempt });
}

/// Register a new debug operation attempt without starting a provider or DAP session.
#[tauri::command]
pub async fn debug_start(
    request: DebugRequest,
    state: State<'_, AppStateWrapper>,
    app: AppHandle,
) -> Result<AcceptedAttempt, AppError> {
    let attempt = state.dap_manager.start_attempt(&request)?;
    let ack = AcceptedAttempt {
        attempt_id: attempt.attempt_id.clone(),
        request_id: attempt.request_id.clone(),
        project_id: attempt.project_id.clone(),
        seq: attempt.seq,
    };
    emit_attempt_event(app.clone(), DebugAttemptEventKind::Started, attempt);
    let attempt_id = ack.attempt_id.clone();
    let app_for_task = app.clone();
    tauri::async_runtime::spawn(async move {
        let state = app_for_task.state::<AppStateWrapper>();
        let sink = event_sink(app_for_task.clone());
        if let Err(error) = state
            .dap_manager
            .drive_attempt(&state, sink, &attempt_id, request)
            .await
        {
            log::warn!("[DAP] debug operation failed: {error}");
        }
    });
    Ok(ack)
}

/// Register a retry attempt while retaining prior attempt history.
#[tauri::command]
pub async fn debug_retry(
    request_id: String,
    state: State<'_, AppStateWrapper>,
    app: AppHandle,
) -> Result<AcceptedAttempt, AppError> {
    let (attempt, request) = state.dap_manager.retry_attempt(&request_id)?;
    let ack = AcceptedAttempt {
        attempt_id: attempt.attempt_id.clone(),
        request_id: attempt.request_id.clone(),
        project_id: attempt.project_id.clone(),
        seq: attempt.seq,
    };
    emit_attempt_event(app.clone(), DebugAttemptEventKind::Retried, attempt);
    let attempt_id = ack.attempt_id.clone();
    let app_for_task = app.clone();
    tauri::async_runtime::spawn(async move {
        let state = app_for_task.state::<AppStateWrapper>();
        let sink = event_sink(app_for_task.clone());
        if let Err(error) = state
            .dap_manager
            .drive_attempt(&state, sink, &attempt_id, request)
            .await
        {
            log::warn!("[DAP] debug operation failed: {error}");
        }
    });
    Ok(ack)
}

/// Cancel an operation attempt through the backend state machine.
#[tauri::command]
pub fn debug_cancel(
    attempt_id: String,
    state: State<'_, AppStateWrapper>,
    app: AppHandle,
) -> Result<DebugAttempt, AppError> {
    let attempt = state.dap_manager.cancel_attempt(&attempt_id)?;
    emit_attempt_event(app, DebugAttemptEventKind::Cancelled, attempt.clone());
    Ok(attempt)
}

/// List retained debug operation attempts for a project.
#[tauri::command]
pub fn debug_list_attempts(
    project_id: String,
    state: State<'_, AppStateWrapper>,
) -> Result<Vec<DebugAttempt>, AppError> {
    Ok(state.dap_manager.list_attempts(&project_id))
}

/// List launch configs for a project.
#[tauri::command]
pub fn dap_list_configs(
    project_id: String,
    worktree_path: Option<String>,
    state: State<'_, AppStateWrapper>,
) -> Result<Vec<LaunchConfig>, AppError> {
    launch_config::list_or_discover_configs(&state, &project_id, worktree_path.as_deref())
}

/// Save launch configs for a project.
#[tauri::command]
pub fn dap_save_configs(
    project_id: String,
    worktree_path: Option<String>,
    configurations: Vec<LaunchConfig>,
    state: State<'_, AppStateWrapper>,
) -> Result<(), AppError> {
    launch_config::save_configs(
        &state,
        &project_id,
        worktree_path.as_deref(),
        configurations,
    )
}

/// Discover entry points for a project.
#[tauri::command]
pub fn dap_discover_entries(
    project_id: String,
    worktree_path: Option<String>,
    state: State<'_, AppStateWrapper>,
) -> Result<Vec<EntryPoint>, AppError> {
    launch_config::discover_entry_points(&state, &project_id, worktree_path.as_deref())
}

/// Start a DAP debug session.
#[tauri::command]
pub async fn dap_start_session(
    project_id: String,
    worktree_path: Option<String>,
    config_name: Option<String>,
    current_file: Option<String>,
    state: State<'_, AppStateWrapper>,
    app: AppHandle,
) -> Result<DapSessionInfo, AppError> {
    state
        .dap_manager
        .start_session(
            &state,
            event_sink(app),
            &project_id,
            worktree_path.as_deref(),
            config_name,
            current_file,
        )
        .await
}

/// Start a DAP debug session from a synthetic launch config (editor inline
/// test debug: lldb launch with program = test binary, args = [name]).
#[tauri::command]
pub async fn dap_start_session_config(
    project_id: String,
    worktree_path: Option<String>,
    config: LaunchConfig,
    state: State<'_, AppStateWrapper>,
    app: AppHandle,
) -> Result<DapSessionInfo, AppError> {
    state
        .dap_manager
        .start_session_config(
            &state,
            event_sink(app),
            &project_id,
            worktree_path.as_deref(),
            config,
        )
        .await
}

/// Stop a DAP debug session.
#[tauri::command]
pub async fn dap_stop_session(
    session_id: String,
    state: State<'_, AppStateWrapper>,
) -> Result<(), AppError> {
    state.dap_manager.stop_session(&session_id).await
}

/// List live DAP sessions belonging to one project.
#[tauri::command]
pub async fn dap_list_sessions(
    project_id: String,
    state: State<'_, AppStateWrapper>,
) -> Result<Vec<DapSessionInfo>, AppError> {
    Ok(state.dap_manager.list_sessions(&project_id).await)
}

/// Set breakpoints for a file.
#[tauri::command]
pub async fn dap_set_breakpoints(
    project_id: String,
    file_path: String,
    breakpoints: Vec<BreakpointLine>,
    state: State<'_, AppStateWrapper>,
) -> Result<Vec<BreakpointSpec>, AppError> {
    state
        .dap_manager
        .set_breakpoints(&state, &project_id, &file_path, breakpoints)
        .await
}

/// Get breakpoints for a project.
#[tauri::command]
pub async fn dap_get_breakpoints(
    project_id: String,
    state: State<'_, AppStateWrapper>,
) -> Result<Vec<BreakpointSpec>, AppError> {
    state.dap_manager.get_breakpoints(&state, &project_id).await
}

/// Set the global-mute flag for a project（per-project 单 bool）。
#[tauri::command]
pub async fn dap_set_breakpoints_muted(
    project_id: String,
    muted: bool,
    state: State<'_, AppStateWrapper>,
) -> Result<(), AppError> {
    state
        .dap_manager
        .set_breakpoints_muted(&state, &project_id, muted)
        .await
}

/// Get the global-mute flag for a project.
#[tauri::command]
pub async fn dap_get_breakpoints_muted(
    project_id: String,
    state: State<'_, AppStateWrapper>,
) -> Result<bool, AppError> {
    state
        .dap_manager
        .get_breakpoints_muted(&state, &project_id)
        .await
}

/// Send a control action (continue, next, etc.) to a DAP session.
#[tauri::command]
pub async fn dap_control(
    session_id: String,
    action: String,
    state: State<'_, AppStateWrapper>,
) -> Result<(), AppError> {
    state.dap_manager.control(&session_id, &action).await
}

/// Get the stack trace for a DAP session.
#[tauri::command]
pub async fn dap_stack_trace(
    session_id: String,
    state: State<'_, AppStateWrapper>,
) -> Result<Vec<StackFrameDto>, AppError> {
    state.dap_manager.stack_trace(&session_id).await
}

/// Fetch the source content behind a DAP `sourceReference` (adapters that keep
/// sources off-disk: remote debuggees, debuggee-provided sources).
#[tauri::command]
pub async fn dap_source_content(
    session_id: String,
    source_reference: i64,
    state: State<'_, AppStateWrapper>,
) -> Result<String, AppError> {
    state
        .dap_manager
        .source_content(&session_id, source_reference)
        .await
}

/// Read a stopped stack frame's source file even when it lives outside the
/// project root (third-party / stdlib code), read-only.
///
/// 授权模型见 [`super::external_source`]：凭据是「会话正停在该路径」，由
/// manager 复核当前调用栈；单次读取设 512KB 上限。前端在项目内读取失败后
/// 兜底调用，失败不建 tab。
#[tauri::command]
pub async fn dap_read_external_source(
    project_id: String,
    session_id: String,
    path: String,
    state: State<'_, AppStateWrapper>,
) -> Result<FileContent, AppError> {
    super::external_source::read_external_source(&state, &project_id, &session_id, &path).await
}

/// Get variables for a stack frame.
#[tauri::command]
pub async fn dap_variables(
    session_id: String,
    frame_id: i64,
    state: State<'_, AppStateWrapper>,
) -> Result<Vec<VariableDto>, AppError> {
    state.dap_manager.variables(&session_id, frame_id).await
}

/// Get child variables for a `variablesReference` (lazy tree expansion).
#[tauri::command]
pub async fn dap_variables_by_reference(
    session_id: String,
    variables_reference: i64,
    state: State<'_, AppStateWrapper>,
) -> Result<Vec<VariableDto>, AppError> {
    state
        .dap_manager
        .variables_by_reference(&session_id, variables_reference)
        .await
}

/// Evaluate an expression in a debug session.
#[tauri::command]
pub async fn dap_evaluate(
    session_id: String,
    expression: String,
    frame_id: Option<i64>,
    state: State<'_, AppStateWrapper>,
) -> Result<String, AppError> {
    state
        .dap_manager
        .evaluate(&session_id, &expression, frame_id)
        .await
}

/// Check whether the adapter for a launch type (`go`, `lldb`, …) is available
/// in the **project** environment (Local / WSL / SSH).
#[tauri::command]
pub async fn dap_check_adapter(
    project_id: String,
    adapter_type: String,
    state: State<'_, AppStateWrapper>,
) -> Result<bool, AppError> {
    project_context::check_adapter(&state, &project_id, &adapter_type).await
}

/// Headless build for editor inline Debug (§4, C1/C4)：参数校验、构建目录校验、
/// 执行与双流截断均在 [`super::build`]（命令层只做调度）。
#[tauri::command]
pub async fn debug_build_test_binary(
    project_id: String,
    worktree_path: Option<String>,
    command: String,
    cwd: String,
    state: State<'_, AppStateWrapper>,
) -> Result<DebugBuildOutput, AppError> {
    build::build_test_binary(
        &state,
        &project_id,
        worktree_path.as_deref(),
        &command,
        &cwd,
    )
    .await
}

/// B'（JDTLS 后端）调试：能力探测 → 直连 JDTLS 内 DAP 端口 → `launch`。
///
/// 只做参数接收 + 调度（编排在 [`DapManager::start_language_debug`]）。结果三态
/// （`session` / `warming` / `unavailable`）：不可用时前端提示等待/安装 Java 语言服务器后重试。
#[tauri::command]
pub async fn debug_java_start(
    project_id: String,
    worktree_path: Option<String>,
    target: JavaJdtlsTarget,
    state: State<'_, AppStateWrapper>,
    app: AppHandle,
) -> Result<crate::dap::adapter::DebugStartOutcome, AppError> {
    state
        .dap_manager
        .start_language_debug(
            &state,
            event_sink(app),
            crate::dap::adapter::DebugRequest::JavaJdtls {
                project_id,
                worktree_path,
                target,
            },
        )
        .await
}
