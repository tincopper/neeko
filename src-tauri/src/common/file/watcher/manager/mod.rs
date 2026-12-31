//! `WatcherManager` 编排：为每个项目启动文件监听，聚合各子模块。
//!
//! - [`classify`]：watcher 事件路径分类（内容事件 / 结构事件过滤）；
//! - [`handle`]：单项目 watcher 句柄（聚合全部运行资源）；
//! - [`callbacks`]：notify 事件回调构建（闭包体抽离，组装编排保持精简）；
//! - [`git_meta_merge`]：git 元数据并入主 watcher 的判定与回调构造；
//! - [`core`]：`WatcherManager` 状态与测试观测口；
//! - [`watch`]：`WatcherManager::watch` 单单元挂载编排；
//! - [`reconcile`]：声明式 reconcile（reconcile_mounted）与释放（unwatch / stop_all）；
//! - [`snapshot`]：快照读、新鲜度判定、脏位与 pull 登记；
//! - [`tickets`]：挂载写入凭证（MountTicket）与 Push 快照写入闸门；
//! - [`store`]：每单元权威 status 登记表（快照 + `computed_at` + `dirty` + 号段）。

mod callbacks;
mod classify;
mod core;
mod git_meta_merge;
mod handle;
mod reconcile;
mod snapshot;
mod store;
mod tickets;
mod watch;

#[cfg(test)]
mod callback_tests;
#[cfg(test)]
mod lifecycle_tests;
#[cfg(test)]
mod tests;

pub use core::WatcherManager;
pub use store::DirtyMask;
