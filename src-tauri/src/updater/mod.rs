//! 应用内版本更新域：检查 → 下载并验签 → 用户确认 → 安装并重启。
//!
//! 分层（依赖方向自上而下，禁止反向）：
//! `commands`（极薄）→ `manager`（编排）→ `gateway`（外部 IO 抽象）→ `tauri-plugin-updater`；
//! `machine` / `progress` / `types` 为纯模块，无 IO、可独立单测。
//!
//! 平台差异（安装形态探测）落在 [`crate::platform::updater`]（红线 10）。

mod changelog;
pub mod commands;
mod events;
mod gateway;
mod machine;
mod manager;
mod progress;
mod types;

pub use commands::*;
pub use events::{TauriStatusSink, UPDATER_STATUS_EVENT};
pub use gateway::{PendingUpdate, TauriGateway, UpdateGateway};
pub use manager::{StatusSink, UpdaterError, UpdaterManager};
pub use types::{
    Changelog, ChangelogCategory, ChangelogEntry, ChangelogRelease, ChangelogSource, GatewayError,
    InstallMode, ReleaseInfo, RemoteRelease, UpdateStatus, RELEASES_BASE_URL,
};

/// 生产装配类型：Tauri 网关 + 管理器。
pub type AppUpdater = UpdaterManager<TauriGateway>;
