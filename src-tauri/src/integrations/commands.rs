//! Tauri commands for external integrations.
//!
//! 命令层极薄：参数校验 + 委派给 `integrations::linear`。密钥只在后端流转，
//! 返回值一律是 [`IntegrationState`]（无 token 字段）。
//!
//! # 为什么四个命令**全部**是 `async` 且返回 `Result`
//!
//! 同步 `#[tauri::command]` 在 Tauri **主线程**执行，而本域每次调用都要等 OS keychain
//! （可阻塞数百毫秒，Linux 走 D-Bus、macOS 可能弹授权框）。一条同步的 `disconnect`
//! 就足以让整个 UI 事件循环停摆。统一 `async + Result<T, AppError>` 让「会等待」
//! 与「会失败」在签名上同时可见（同源判据见 `terminal/commands.rs` 的 async 说明）。

use tauri::State;

use crate::integrations::linear::{IntegrationState, LinearClient, LinearIssue, LINEAR_PAGE_LIMIT};
use crate::AppError;
use crate::AppStateWrapper;

/// Current Linear connection state (non-sensitive).
#[tauri::command]
pub async fn linear_status(
    state: State<'_, AppStateWrapper>,
) -> Result<IntegrationState, AppError> {
    Ok(LinearClient::new(state.secret_store()).status().await)
}

/// Validate and store a Linear Personal API Key.
#[tauri::command]
pub async fn linear_connect(
    api_key: String,
    state: State<'_, AppStateWrapper>,
) -> Result<IntegrationState, AppError> {
    Ok(LinearClient::new(state.secret_store())
        .connect(&api_key)
        .await)
}

/// Remove the stored Linear API key (idempotent).
#[tauri::command]
pub async fn linear_disconnect(
    state: State<'_, AppStateWrapper>,
) -> Result<IntegrationState, AppError> {
    Ok(LinearClient::new(state.secret_store()).disconnect().await)
}

/// Read-only Linear work items (account-level, no project binding).
#[tauri::command]
pub async fn linear_list_work_items(
    limit: Option<u32>,
    state: State<'_, AppStateWrapper>,
) -> Result<Vec<LinearIssue>, AppError> {
    let limit = limit.unwrap_or(LINEAR_PAGE_LIMIT);
    LinearClient::new(state.secret_store())
        .list_work_items(limit)
        .await
        // `Unsupported` 而不是 `InvalidInput`：这里的失败原因是「未连接 / 凭据不可用 /
        // 服务端拒绝」，**没有一条是用户填错了参数**。报成 `Invalid input:` 会让用户
        // 去检查自己的输入，而真正该做的是去 Settings 连一次（`general.md` §5
        //「失败可解释」—— 错误分类本身也是解释的一部分）。
        .map_err(|state| AppError::Unsupported(state.message()))
}
