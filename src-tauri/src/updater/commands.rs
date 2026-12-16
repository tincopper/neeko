//! 更新域 Tauri 命令层（红线 6：只做参数校验与调度）。
//!
//! 所有操作经 [`AppUpdater`]（`Arc` 托管）转发；安装是阻塞磁盘 IO，进 `spawn_blocking`。
//! 前端**不**持有 `updater:*` capability —— 安装前必须经过后端关闭清理（路径唯一）。

use std::sync::Arc;

use tauri::{AppHandle, Manager, State};

use crate::app_state::AppStateWrapper;
use crate::updater::manager::UpdaterError;
use crate::updater::types::{Changelog, UpdateStatus};
use crate::updater::AppUpdater;
use crate::AppError;

impl From<UpdaterError> for AppError {
    fn from(err: UpdaterError) -> Self {
        match err {
            UpdaterError::Busy(inner) => AppError::Conflict(inner.to_string()),
            UpdaterError::NothingPending => AppError::Conflict("no downloaded update".into()),
            UpdaterError::Gateway(gateway) => AppError::Unknown(gateway.to_string()),
        }
    }
}

/// 读取当前更新快照（前端挂载时调用一次，兜住订阅事件之前的推送）。
#[tauri::command]
#[must_use]
pub fn updater_get_status(updater: State<'_, Arc<AppUpdater>>) -> UpdateStatus {
    updater.status()
}

/// 检查远端版本。
#[tauri::command]
pub async fn updater_check(updater: State<'_, Arc<AppUpdater>>) -> Result<UpdateStatus, AppError> {
    updater.check().await.map_err(Into::into)
}

/// 后台静默检查（自动触发）：不广播 `Checking`，且不会让已知可用更新消失。
#[tauri::command]
pub async fn updater_check_background(
    updater: State<'_, Arc<AppUpdater>>,
) -> Result<UpdateStatus, AppError> {
    updater.check_background().await.map_err(Into::into)
}

/// 聚合 `(current, latest]` 区间的 changelog（后端按版本对缓存）。
#[tauri::command]
pub async fn updater_changelog(updater: State<'_, Arc<AppUpdater>>) -> Result<Changelog, AppError> {
    updater.changelog().await.map_err(Into::into)
}

/// 下载并验签（不安装）。
#[tauri::command]
pub async fn updater_download(
    updater: State<'_, Arc<AppUpdater>>,
) -> Result<UpdateStatus, AppError> {
    updater.download().await.map_err(Into::into)
}

/// 安装已下载的更新并重启应用。
///
/// 顺序不可交换：先关闭后台资源（PTY / watcher / LSP / HTTP）再交给安装器 ——
/// Windows 的 NSIS 会立刻结束当前进程。清理之后即使安装失败也重启回旧版本，
/// 不允许停在后台已被拆除的半死状态。
#[tauri::command]
pub async fn updater_install_and_restart(
    app: AppHandle,
    updater: State<'_, Arc<AppUpdater>>,
) -> Result<(), AppError> {
    let updater = Arc::clone(&updater);
    let prepare_app = app.clone();

    let (outcome, prepared) = tauri::async_runtime::spawn_blocking(move || {
        let mut prepared = false;
        let outcome = updater.install(|| {
            prepare_app.state::<AppStateWrapper>().shutdown_background();
            prepared = true;
        });
        (outcome, prepared)
    })
    .await
    .map_err(|err| AppError::Unknown(format!("updater install task failed: {err}")))?;

    match (outcome, prepared) {
        (Ok(()), _) => {
            app.state::<AppStateWrapper>().mark_restarting();
            app.restart();
        }
        (Err(UpdaterError::NothingPending), false) => Err(UpdaterError::NothingPending.into()),
        // 后台已拆除：无论安装成功与否都必须重启（失败则回到旧版本）。
        (Err(err), true) => {
            log::error!("update install failed after shutdown, restarting old version: {err}");
            app.state::<AppStateWrapper>().mark_restarting();
            app.restart();
        }
        (Err(err), false) => Err(err.into()),
    }
}
