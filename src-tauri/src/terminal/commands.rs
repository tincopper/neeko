//! Tauri commands for terminal session lifecycle.

#[allow(clippy::wildcard_imports)]
use crate::common::terminal::types::*;
use crate::AppError;
use crate::AppStateWrapper;
use tauri::State;

/// Creates a new PTY terminal session addressed by Workspace.
///
/// 运行根（cwd）由后端从 Workspace 身份派生：缺省 = `repo.root()`（工作树根 /
/// 项目根），`working_dir` 为可选的 Workspace 内子目录覆盖。
///
/// `agent_id` 是这条终端跑哪个 agent —— **显式字段**：前端创建时就知道答案，
/// 从 `command` 字符串反推是同一类缺陷（`ChatLaunch::inprocess` 的教训：推断会
/// 覆盖它本不覆盖的情况）。live-sessions 的图标与占位标题都取自它。
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn create_terminal_session(
    workspace: crate::common::git::WorkspaceSession,
    cols: u16,
    rows: u16,
    shell: Option<String>,
    working_dir: Option<String>,
    command: Option<String>,
    agent_id: Option<String>,
    // 纯 shell 会话恢复时的旧 `session_id`：后端读它的历史日志并在建 PTY 阶段回放。
    // 不传（含 agent TUI / 新建会话）即行为不变。
    resume_from: Option<String>,
    state: State<'_, AppStateWrapper>,
    app_handle: tauri::AppHandle,
) -> Result<TerminalSession, AppError> {
    // 唯一解析入口：Workspace 身份 → (项目环境, 执行目标, 已解析 WorkspaceRef)——一次读项目取齐。
    // 禁止退化成按 project 解析（会丢 worktree 维度，worktree 视图静默按主仓执行）。
    let (environment, target, repo) = state.resolve_workspace_target_with_env(&workspace).await?;
    // 运行根 = 该 Workspace 的根（子目录覆盖只影响进程 cwd，不影响主题等项目级产物）。
    let workspace_root = repo.root();
    // 缺省 cwd = 该 Workspace 的根；可选覆盖须落在根之内（越界 → InvalidInput）。
    let cwd = crate::terminal::services::resolve_terminal_cwd(
        &target,
        workspace_root,
        working_dir.as_deref(),
    )
    .await?;
    // 原生事实在这里一次成型（只有命令层拿得到 `state`）：地址 + 运行根 + agent。
    // 占位标题不在这里编 —— 终端在 CLI 自报 OSC 标题前没有名字（见 `wiring::pty`）。
    let registration = crate::live_sessions::wiring::pty::TerminalRegistration {
        workspace,
        cwd,
        agent_id,
        // 用户自己开的终端：不是任何成员的会话。
        attribution: crate::live_sessions::SessionAttribution::User,
    };
    state
        .terminal_router
        .create_session(
            &environment,
            &registration,
            workspace_root,
            crate::terminal::launch::TerminalLaunch {
                cols,
                rows,
                shell,
                command,
                resume_from,
                // IPC 边界不暴露 argv / 环境注入：命令层只创建普通终端或任务终端。
                // 团队成员会话由团队域的执行层自己构造 `TerminalLaunch`。
                argv: None,
                extra_env: Vec::new(),
            },
            app_handle,
        )
        .await
}

/// Closes a terminal session by ID.
///
/// `app_handle` 用于发出 live-sessions 变更（侧栏据此移除该会话行）。
#[tauri::command]
pub fn close_terminal_session(
    session_id: String,
    state: State<AppStateWrapper>,
    app_handle: tauri::AppHandle,
) {
    state
        .terminal_router
        .close_session(&session_id, Some(&app_handle));
}

/// 切换会话的分离态：`true` = 后台运行（tab 关了但进程继续跑），`false` = 接回界面。
///
/// 返回 `false` = 该会话已经不在跑（drain 不存在）—— 调用方据此跳过「后台运行」这个选项。
#[tauri::command]
#[must_use]
pub fn detach_terminal_session(
    session_id: String,
    detached: bool,
    state: State<'_, AppStateWrapper>,
) -> bool {
    state
        .terminal_router
        .set_drain_detached(&session_id, detached)
}

/// Resizes a terminal session to the specified column/row dimensions.
#[tauri::command]
pub fn resize_terminal(
    session_id: String,
    cols: u16,
    rows: u16,
    state: State<AppStateWrapper>,
) -> Result<(), AppError> {
    state
        .terminal_router
        .resize_session(&session_id, cols, rows)
}

/// 接回既有会话时逼 TUI 整屏重绘（SIGWINCH 双跳：真实尺寸 → 多一行 → 真实尺寸）。
///
/// 新建的 xterm 从输出流的**中段**开始解析，而 TUI 只做差量重绘 —— 屏幕与它的模型错位。
/// 与 TUI 无关的「请整屏重画」信号只有 SIGWINCH，同尺寸 resize 不产生它，所以必须先改到
/// 临时尺寸再改回。第一跳同步生效，后两跳在后台完成，命令立即返回；序列与裁决见
/// `common::terminal::repaint`。
#[tauri::command]
pub fn repaint_terminal_session(
    session_id: String,
    cols: u16,
    rows: u16,
    state: State<AppStateWrapper>,
) -> Result<(), AppError> {
    state
        .terminal_router
        .repaint_session(&session_id, cols, rows)
}

/// Drains all buffered terminal output for a session as raw bytes.
///
/// 内存治理（credit-pull 协议）：数据走二进制 Response（前端得 ArrayBuffer），
/// 零 JSON 序列化开销。前端由全局共享轮询器（`createPollingDrainScheduler`，
/// 100ms tick）定期拉取 —— 无 wake-hint 事件（方案 B 去 eval 化）。
///
/// 必须保持 async：同步命令在 Tauri 主线程执行，多会话并发输出时 drain
/// invoke 洪泛会挤占主线程，饿死 create_terminal_session 等全部命令
/// （冻结故障回炉，任务 design.md §8.1 放大器 A）。
#[tauri::command]
pub async fn terminal_drain(
    session_id: String,
    state: State<'_, AppStateWrapper>,
) -> Result<tauri::ipc::Response, AppError> {
    state.terminal_router.drain(&session_id)
}
/// Long-poll drain: 无数据时挂起至 push/close/超时（前端每 session 一条挂起 fetch）。
/// `timeout_ms` 后端钳制到 1–30s（`timeout_ms == 0` 视为 1s）。
/// 必须保持 async：挂起等待在 tokio 上执行，不占 Tauri 主线程。
#[tauri::command]
pub async fn terminal_drain_wait(
    session_id: String,
    timeout_ms: u64,
    state: State<'_, AppStateWrapper>,
) -> Result<tauri::ipc::Response, AppError> {
    state
        .terminal_router
        .drain_wait(&session_id, timeout_ms)
        .await
}

/// 多路复用 long-poll drain（T8）：一次 IPC 拉取多个会话的积压输出（二进制帧）。
/// 无数据时挂起至任一请求会话 push/close/超时；前端全局仅保持 1 条挂起请求。
/// `background_ids` 是其中的隐藏会话（tab 开着但未显示）：输出不丢，按时延预算批量放行。
#[tauri::command]
pub async fn terminal_drain_wait_multi(
    session_ids: Vec<String>,
    background_ids: Vec<String>,
    timeout_ms: u64,
    state: State<'_, AppStateWrapper>,
) -> Result<tauri::ipc::Response, AppError> {
    state
        .terminal_router
        .drain_wait_multi(&session_ids, &background_ids, timeout_ms)
        .await
}

/// 唤醒挂起的多路复用 long-poll（前端新增/恢复会话或解除背压时调用，立即以最新请求集重启）。
#[tauri::command]
pub fn terminal_drain_multi_wake() {
    crate::common::terminal::drain::notify_multiplex();
}
